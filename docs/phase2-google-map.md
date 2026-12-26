# 段階 2（Google Map）仕様書

最終更新: 2026-12-26

[PoC ロードマップ](./roadmap.md)の段階 2 で作るものを定める。[段階 1](./phase1-foundation.md) の API とデータモデルを土台にする。

## 目的

Google Map のリンクから place ID を特定し、店舗の候補としてユーザーに見せる。保存は、段階 1 と同じくユーザーが確認した後に行う。

## 範囲

| 作るもの | 作らないもの |
|---|---|
| 短縮 URL の展開 | X・Instagram の解析（段階 3・4） |
| URL からの店名・位置・識別子の取り出し | `cid` だけの URL の自動解析 |
| Places API による検索と照合 | 解析の非同期化、ジョブキュー |
| 候補と確定済み店舗の店名・住所の表示用取得 | 画面 |
| 正解率を測る評価用コマンド | place ID の定期更新 |

## 実リンクでの確認結果

2026-12-25 に、店舗ページの短縮 URL 1 件と Places API (New) で確かめた。

| 確かめたこと | 結果 |
|---|---|
| 短縮 URL の展開 | 1 回の転送で `www.google.com/maps/place/...` になった |
| 展開後の URL に place ID があるか | ない。`0x...:0x...` 形式の識別子がある |
| 店名と位置で検索 | 1 件だけ返り、識別子から計算した place ID と一致した |
| 存在しない短縮 URL | `404` が返った |
| 存在しない place ID の照会 | `404`（`NOT_FOUND`）が返った |
| `cid` だけの URL | 転送先に店名や識別子が出ず、店舗を特定できなかった |

同じ地点で検索条件を変えた結果は次のとおり。`pageSize` は 5 とした。

| 検索語 | 範囲を優先（`locationBias`、半径 200 m） | 範囲を限定（`locationRestriction`、約 400 m 四方） |
|---|---|---|
| サンプルの店名 | 1 件 | 1 件（同じ店） |
| チェーン店の名前 A | 5 件 | 1 件（左の 5 件に含まれない） |
| チェーン店の名前 B | 5 件 | 1 件（左の 5 件に含まれない） |
| 実在しない店名 | 5 件 | 1 件 |

ここから 2 つのことを決めた。

- **検索は範囲を限定する。** 優先するだけでは、範囲外の店舗が上位に並ぶ。
- **検索結果だけでは正しい店と判断しない。** 実在しない店名でも結果が返るため、識別子から計算した place ID と照合する。

## 処理の流れ

`POST /links` の中で同期的に行う。

```mermaid
flowchart TD
    A[リンクを PENDING で保存] --> B{短縮 URL か}
    B -- はい --> C[転送先の URL を取得]
    B -- いいえ --> D[店名・位置・識別子を取り出す]
    C --> D
    D --> E[Places API で検索]
    D --> F[識別子から place ID を計算して照会]
    E --> G[照合して候補を決める]
    F --> G
    G --> H[候補を保存し NEEDS_CONFIRMATION にする]
```

外部への通信は、データベースのトランザクションの外で行う。

### 1. 短縮 URL の展開

- 通信するのは `maps.app.goo.gl` と、`goo.gl/maps/` だけとする。自動の転送は使わず、`Location` ヘッダーを 1 回ずつ読む。
- 転送先が段階 1 で受け付ける Google Map の URL になったら止める。Google Map のページ本体は取得しない。
- 転送先が短縮 URL のときだけ続け、3 回で打ち切る。それ以外のホストへは通信しない。
- 短縮 URL は、段階 1 の決まりで正規化した形（`https`、クエリなし）で呼ぶ。
- 展開後の URL は、店名と位置を含むため DB にもログにも残さない。

### 2. 情報の取り出し

| 取り出すもの | 場所 |
|---|---|
| 店名 | `/maps/place/` か `/maps/search/` の次の部分。`+` は空白に直し、地図の表示位置と `data=` は店名とみなさない。なければ `query`、`q` |
| 店の位置 | `!3d{緯度}!4d{経度}` |
| 識別子 | `!1s0x{16 進数}:0x{16 進数}`、または `ftid` |
| place ID | `query_place_id`。なければ、店名の場所にある `place_id:{place ID}` |

- `@緯度,経度` は地図の表示中心で、店の位置とは異なる。`!3d`・`!4d` がないときも使わない。
- `ftid` は、`q` と組み合わせた共有 URL に付くことがあるとされる。サンプルでは確認できていないため、段階 0 のデータで確かめる。
- 店名の場所にある値が座標か `place_id:` で始まる値なら、店名とみなさず、次の場所を見る。
  - 座標は `35.6592,139.7243`、`loc:35.6592,139.7243`、`35°39'33.1"N 139°43'27.5"E` の形とする。座標を検索語にすると、無関係な店舗が候補に出るおそれがある。店の位置としても使わない。
  - 座標しかない URL は、通信せずに候補を 0 件にし、ユーザーに手入力してもらう。
- `cid` だけの URL からは何も取り出せないため、通信せずに候補を 0 件にし、ユーザーに手入力してもらう。短縮 URL の展開先が `cid` だけのときも同じ。
- `query_place_id` は Google の公式ドキュメントにある指定方法。`!` で始まる項目、識別子、`ftid` は公式の説明が見つからず、形式が変わる可能性がある。

### 3. Places API での検索

`POST https://places.googleapis.com/v1/places:searchText` を呼ぶ。

```json
{
  "textQuery": "店名",
  "pageSize": 3,
  "languageCode": "ja",
  "regionCode": "JP",
  "locationRestriction": {
    "rectangle": {
      "low": { "latitude": 35.6574, "longitude": 139.7221 },
      "high": { "latitude": 35.6610, "longitude": 139.7265 }
    }
  }
}
```

- `X-Goog-FieldMask` は `places.id` だけにする。この使い方は無料で、月の上限がない。
- 矩形は、店の位置から東西南北に約 200 m とする。
- 位置が取れないときは範囲を指定せずに検索する。
- 店名が取れないときは検索しない。

### 4. 識別子からの place ID の計算

識別子 `0x{A}:0x{B}` の A と B を、それぞれ 8 バイトのリトルエンディアンにする。次の並びをつなぎ、パディングなしの base64url にする。

```text
0A 12 09 {A の 8 バイト} 11 {B の 8 バイト}
```

| 入力 | 出力 |
|---|---|
| `0x60188b706264af7b:0x5836afbc4b21cb5d` | `ChIJe69kYnCLGGARXcshS7yvNlg` |

この変換は公式に説明されたものではない。計算した place ID と、URL に書かれた place ID（`query_place_id` か `place_id:` の値）は、必ず `GET https://places.googleapis.com/v1/places/{placeId}` で照会する。`X-Goog-FieldMask` は `id` だけにし、応答に入っている `id` を使う。`404` のときは、その place ID を捨てる。

URL に書かれた place ID はユーザーが送った値なので、place ID として読めないことがある。英数字・`-`・`_` 以外を含む値は照会せずに捨て、照会に `400` が返った値も捨てる。ただし、API キーが無効なときも `400` が返るため、応答の `API_KEY_INVALID` で見分けて `PLACES_AUTH_ERROR` にする。

### 5. 候補の決め方

「URL の ID」は、照会に成功した、URL に書かれた place ID か、計算した place ID を指す。両方あれば URL に書かれた方を優先する。

| 状況 | 候補 | `confidence` |
|---|---|---|
| URL の ID と検索 1 位が一致 | その 1 件だけ | 0.95 |
| URL の ID が検索 2 位以下にある | URL の ID を 1 件目にし、残りの検索結果を続ける | 0.8、以降 0.3、0.2 |
| URL の ID が検索結果にない | 同上 | 0.7、以降 0.3、0.2 |
| URL の ID がない | 検索結果を順に並べる | 0.5、0.3、0.2 |
| どちらもない | 0 件。ユーザーが手入力する | なし |

- 候補は最大 3 件とし、`confidence` の高い順に返す。
- `confidence` は並び順のための仮の値で、確率ではない。段階 0 のデータで見直す。

## 失敗と再試行

候補が 0 件のときは失敗ではなく、`NEEDS_CONFIRMATION` にする。通信などの問題で解析を終えられなかったときだけ `FAILED` にし、`failureReason` に次の値を入れる。

| `failureReason` | 条件 |
|---|---|
| `SHORT_LINK_NOT_FOUND` | 短縮 URL が `404` を返した |
| `SHORT_LINK_UNRESOLVED` | 転送先が Google Map の URL ではない、または 3 回で展開できない |
| `UPSTREAM_TIMEOUT` | 時間内に応答がない |
| `UPSTREAM_ERROR` | Places API か短縮 URL が `5xx` などを返した、または接続に失敗した |
| `PLACES_QUOTA_EXCEEDED` | Places API が `429` を返した |
| `PLACES_AUTH_ERROR` | API キーが無効、または制限で拒否された |

- 1 回の通信は 3 秒、解析全体は 10 秒で打ち切る。`5xx`、時間切れ、接続の失敗は 1 回だけ再試行する。表示用の取得にも同じ制限を使う。
- 検索と照会の片方だけが失敗したときは、成功した方の結果で候補を決める。成功した方の候補が 0 件なら `FAILED` にする。両方が失敗したときは、検索の失敗理由を入れる。
- 解析が失敗しても `POST /links` は `201` を返し、`status` で失敗を伝える。
- 次のどちらかのリンクが `POST /links` で再び送られたら、解析をやり直す。返す HTTP ステータスは `200` のまま。
  - `FAILED` のリンク
  - `PENDING` のまま 60 秒を過ぎたリンク
- 解析の開始時に `resolveStartedAt` を更新し、結果は `status` が `PENDING` で、`resolveStartedAt` が開始時の値と同じときだけ書き込む。古い解析が新しい結果を上書きすることと、確認済みのリンクを戻すことを防ぐ。
- やり直しで得た候補は、前の候補と入れ替える。

## API の変更

`GET /links/:id` の `candidates` と `restaurants` の要素に、表示用の `place` を加える。

```json
{
  "id": "019b5400-0000-7000-8000-000000000002",
  "googlePlaceId": "ChIJe69kYnCLGGARXcshS7yvNlg",
  "confidence": 0.95,
  "place": {
    "name": "Google から取得した店名",
    "address": "Google から取得した住所",
    "googleMapsUri": "https://maps.google.com/?cid=..."
  }
}
```

- ユーザーが店舗を確認するには店名が要るため、この段階で加える。
- 値は Place Details で都度取得し、DB にもログにも残さない。
- 確認済み（`CONFIRMED`）のリンクでは、候補を選び直さないため、`candidates` の `place` は取得せず、すべて `null` にする。店名がない店舗と同じ place ID の候補も `null` にそろえ、店名は `restaurants` の `place` で返す。
- 店名が返らないときは `place` を `null` にする。住所と URL が返らないときは空文字にする。
- 店名を自社の DB に持つ店舗（`name` がある店舗）は、Google から取得せず `place` を `null` にする。[店舗データ](./overture-places.md#確認post-linksidconfirm-の追加)で加えた。
- place ID がない店舗と、取得に失敗したときは `place` を `null` にする。取得に失敗しても `GET /links/:id` は `200` を返す。
- `POST /links` と確認 API の応答には `place` を含めない。クライアントは `GET /links/:id` で取得する。
- 画面に出すときは Google Maps の帰属表示が必要になる。

`POST /links` と `POST /links/:id/confirm` の入力は変えない。

## データモデルの変更

```prisma
enum CandidateSource {
  URL_ID
  SEARCH
  BOTH
}
```

| モデル | 加える項目 | 用途 |
|---|---|---|
| `SourceLink` | `resolveStartedAt DateTime?` | 解析のやり直しと競合の制御 |
| `LinkCandidate` | `source CandidateSource` | 候補の出どころ。どの方法が効いたかを段階 5 で比べる |

`source` は必須とする。段階 1 では候補が作られないため、既存データの移行は要らない。

## 段階 1 からの変更

- URL の正規化で残すクエリに `ftid` を加える。今の決まりでは、識別子が正規化で消える。
- `maps.google.com/maps?q=...` と `maps.google.com/maps?cid=...` も受け付ける。正規化後は `https://www.google.com/maps?...` にそろえる。短縮 URL の展開先としても受け付ける。
- 解析には正規化後の URL ではなく、`originalUrl` を使う。

## 費用

公式の料金表による。金額は 1,000 回あたり。

| 呼び出し | 区分 | 無料枠（月） | 超えた分 |
|---|---|---|---|
| 検索（`places.id` だけ） | Text Search Essentials (IDs Only) | 無制限 | なし |
| 照会（`id` だけ） | Place Details Essentials (IDs Only) | 無制限 | なし |
| 表示用の取得（店名、住所、Google Map の URL） | Place Details Pro | 5,000 回 | $17 |

表示用の取得は、`GET /links/:id` のたびに、確認前のリンクでは候補 1 件につき 1 回、確認済みのリンクでは店名を自社の DB に持たない店舗 1 件につき 1 回かかる。確認済みのリンクの候補にはかからない。Field Mask に項目を足すと区分が上がることがあるため、テストで固定する。

## 秘密情報

- API キーは環境変数 `GOOGLE_MAPS_API_KEY` で渡す。設定されていなければ起動時にエラーにする。
- キーは Places API (New) だけに制限する。
- キーはヘッダーで送り、URL、ログ、エラー応答に含めない。

## テストと評価

- 自動テストと CI では外部へ通信せず、応答を固定した代役を使う。
- 評価用コマンドは、リポジトリの外にある CSV（ケース ID、URL、正解の place ID。1 行目は見出し）を読み、評価表の「結果」シートに貼れる CSV を出す。実リンクはリポジトリに入れない。
- 正解率は、候補の 1 件目が正解と一致した割合とし、CSV とは別に標準出力へ出す。正解の place ID が空のケースは割合に含めず、件数だけを出す。
- `cid` だけの URL は自動で特定できないため、評価用 30 件に含めず、別に集計する。
- `--check` を付けると、通信せずに入力の CSV だけを検査する。API キーは要らない。店舗が実在するかは確かめない。

| 検査の結果 | 条件 |
|---|---|
| 誤り（終了コード 1） | 見出しがない、ケースがない、ケース ID がない、Google Map の URL ではない、ケース ID か正規化後の URL が重複、place ID に英数字・`-`・`_` 以外がある |
| 確認が必要 | 正解の place ID が重複、place ID が `ChIJ` で始まる 27 文字ではない |

検査では、正解率に含める件数、正解の place ID がない件数、`cid` 別枠の件数、短縮 URL の件数も出す。URL は出力しない。

「結果」シートの 1 行は、正解の店舗 1 件を 1 回実行した結果とする。店名、住所、位置、URL は出力しない。

| 列 | 値 |
|---|---|
| 実行日 | `YYYY-MM-DD`（日本時間） |
| バージョン | コミットの短いハッシュ。未コミットの変更があれば末尾に `-dirty` を付ける |
| ケースID | 入力の値。「リンク」シートとつなげるために使う |
| 正解の place ID | 入力の値。Google Map にない店舗は空 |
| 候補1、候補2、候補3 | place ID。なければ空 |
| 正解の順位 | `1`、`2`、`3`、`圏外`。正解の place ID が空なら空。大文字と小文字を区別して比べる |
| 失敗理由 | `FAILED` なら `取得失敗`、`FAILED` ではなく候補が 0 件なら `照合で見つからない`。ほかの理由は人が後から入れる |
| 処理時間 | リンク 1 件の解析にかかった時間（ミリ秒の整数） |
| 費用 | USD。解析は ID だけの取得なので `0` |
| 集計区分 | `評価` か `cid 別枠` |
| 候補1の confidence、候補1の source | 候補がなければ空 |
| status、failureReason | 解析の結果。失敗していなければ `failureReason` は空 |

## 完了条件

- [ ] サンプルの短縮 URL から正しい place ID が 1 件だけ候補に出る。
- [ ] 識別子から place ID を計算する処理が、上の表の例と一致する。
- [ ] 「候補の決め方」の 5 つの状況を、それぞれ自動テストで確かめられる。
- [ ] 許可していないホストへの転送では、そのホストへ通信しない。
- [ ] 同じ店舗を指す別々のリンクを確認しても、店舗が 1 件になる。
- [ ] 解析に失敗したリンクを、手入力で確認できる。再送で解析をやり直せる。
- [ ] 解析中に確認や再送が重なっても、結果が上書きされない。
- [ ] Google 由来の店名・住所・位置・展開後の URL が、DB とログに残らない。
- [ ] 段階 0 の Google Map 30 件のうち、29 件以上で候補の 1 件目が正解になる。

## 未決事項

- **`FAILED` のときの再試行を、ユーザーの再送だけに頼ってよいか。** 本開発で非同期にするときに見直す。
- **識別子の計算方法がどれだけ当たるか。** 確認できたのは 1 件だけで、段階 0 のデータで測る。

## 参照

- [Text Search (New)](https://developers.google.com/maps/documentation/places/web-service/text-search)
- [Place Details (New)](https://developers.google.com/maps/documentation/places/web-service/place-details)
- [項目ごとの料金区分](https://developers.google.com/maps/documentation/places/web-service/data-fields)
- [料金表](https://developers.google.com/maps/billing-and-pricing/pricing)
- [Maps URLs](https://developers.google.com/maps/documentation/urls/get-started)
- [Places API のポリシー](https://developers.google.com/maps/documentation/places/web-service/policies)
