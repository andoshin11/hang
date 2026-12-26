# 段階 1（土台）仕様書

最終更新: 2026-12-25

[PoC ロードマップ](./roadmap.md)の段階 1 で作るものを定める。

## 目的

3 サービスの URL を判別して登録し、ユーザーが手入力した店舗を、確認後に保存できるようにする。

外部サービスへの通信は行わない。店舗の候補を自動で出す処理は段階 2 以降で加え、段階 1 では候補が常に 0 件になる。

## 範囲

| 作るもの | 作らないもの |
|---|---|
| NestJS、Prisma ORM、Postgres の構成 | 短縮 URL の展開、place ID の特定（段階 2） |
| リンク登録 API、リンク取得 API、確認 API | X の投稿の扱い（段階 3） |
| URL の判別、正規化、重複排除 | 投稿の埋め込み表示（段階 4） |
| 上記の自動テスト | 認証、画面、確認後の編集・取り消し |

## 技術の前提

- Prisma ORM は 8 系を使う。Postgres 向けの正式版で、公式の NestJS ガイドも 8 系の書き方になっている。
- 8.0.1 は 2026-12-22 に公開されたばかりのため、問題が出たら 7 系に切り替える。7 系は 2028-06-22 までサポートされる。
- Node.js は 24.11 以上、Postgres は 18 を使う。

## 状態遷移

```mermaid
stateDiagram-v2
    [*] --> PENDING: リンクを登録
    PENDING --> NEEDS_CONFIRMATION: 解析が終わった
    PENDING --> FAILED: 解析に失敗した
    NEEDS_CONFIRMATION --> CONFIRMED: ユーザーが確認した
    FAILED --> CONFIRMED: ユーザーが手入力で確認した
    CONFIRMED --> [*]
```

| 状態 | 意味 | 確認 API |
|---|---|---|
| `PENDING` | 解析中 | 受け付けない |
| `NEEDS_CONFIRMATION` | ユーザーの確認待ち。候補が 0 件でもこの状態になる | 受け付ける |
| `FAILED` | 自動の解析に失敗した。理由は `failureReason` に入る | 受け付ける |
| `CONFIRMED` | 店舗の保存と紐付けが終わった | 受け付けない |

- 候補が見つからないことは失敗として扱わない。`FAILED` は通信エラーなどで解析を終えられなかった場合に使う。
- 段階 1 には解析処理がないため、登録と同じトランザクションで `NEEDS_CONFIRMATION` まで進める。`PENDING` と `FAILED` は段階 2 から使う。

## API

リクエストとレスポンスは JSON とする。日時は ISO 8601 形式の UTC で返す。

### リンク登録：`POST /links`

```json
{ "url": "https://x.com/example/status/1234567890?s=20" }
```

新しく登録したときは `201`、正規化後の URL が登録済みのときは `200` で既存のリンクを返す。

```json
{
  "id": "019b5400-0000-7000-8000-000000000001",
  "provider": "X",
  "originalUrl": "https://x.com/example/status/1234567890?s=20",
  "normalizedUrl": "https://x.com/i/status/1234567890",
  "status": "NEEDS_CONFIRMATION",
  "failureReason": null,
  "candidates": [],
  "restaurants": [],
  "createdAt": "2026-12-25T06:00:00.000Z"
}
```

- `candidates` の要素は `{ "id", "googlePlaceId", "confidence" }`。
- `restaurants` は確認済みの店舗。要素は `{ "id", "googlePlaceId", "name", "address", "confirmedAt" }`。[店舗データ](./overture-places.md#確認post-linksidconfirm-の追加)で `overtureId`、`latitude`、`longitude` を加えた。
- 同じ URL が同時に送られたときは、`normalizedUrl` の一意制約を使って片方だけを登録し、もう片方には既存のリンクを返す。違反のエラーになると Postgres のログに URL が残るため、`ON CONFLICT DO NOTHING` で違反を起こさずに飛ばす。

### リンク取得：`GET /links/:id`

リンク登録と同じ形で返す。段階 2 以降に解析が非同期になっても、クライアントはこの API で状態を確かめられる。

### 確認：`POST /links/:id/confirm`

ユーザーが確認した店舗を 1 件以上送る。まとめ投稿に対応するため、配列で受け取る。

```json
{
  "restaurants": [
    { "type": "candidate", "candidateId": "019b5400-0000-7000-8000-000000000002" },
    { "type": "manual", "name": "テスト食堂", "address": "東京都渋谷区" }
  ]
}
```

| `type` | 使う場面 | 項目 |
|---|---|---|
| `candidate` | 候補を選んだ | `candidateId`（必須）。このリンクの候補に限る |
| `manual` | 候補にない、または内容が違う | `name`（必須、1〜100 文字）、`address`（任意、200 文字まで） |

`200` で、リンク登録と同じ形を返す。`status` は `CONFIRMED` になり、`restaurants` に保存した店舗が入る。

取り込んだ店舗を選ぶ `overture` は、[店舗データの仕様書](./overture-places.md#確認post-linksidconfirm-の追加)で加えた。

処理は 1 つのトランザクションで行う。どれか 1 件でも失敗したら、何も保存しない。

1. `status` が `NEEDS_CONFIRMATION` か `FAILED` のときだけ `CONFIRMED` に更新する。更新が 0 件なら `409` を返す。これで同時に送られても二重に保存されない。
2. `candidate` は、同じ `googlePlaceId` の店舗があれば使い、なければ作る。作るときは `placeIdRefreshedAt` に候補の `createdAt` を入れる。
3. `manual` は、前後の空白を除いて新しい店舗を作る。同名の店舗があっても統合しない。
4. 店舗とリンクを紐付ける。

確認後も候補は消さず、段階 5 の正解率の集計に使う。

### エラー

```json
{ "code": "UNSUPPORTED_URL", "message": "対応していない URL です" }
```

| HTTP | `code` | 条件 |
|---|---|---|
| 400 | `INVALID_REQUEST` | JSON として読めない、必須項目がない、型が違う、文字数を超えた、`restaurants` が空または 20 件を超えた、同じ候補を 2 回指定した |
| 400 | `INVALID_URL` | URL として解釈できない、2,048 文字を超えた（正規化後も同じ上限）、`http`・`https` 以外、ユーザー情報やポート番号を含む |
| 404 | `LINK_NOT_FOUND` | リンクがない |
| 409 | `LINK_NOT_READY` | リンクが `PENDING` |
| 409 | `LINK_ALREADY_CONFIRMED` | リンクが `CONFIRMED` |
| 422 | `UNSUPPORTED_URL` | 対応サービスの店舗・投稿の URL ではない |
| 422 | `CANDIDATE_NOT_FOUND` | 候補がない、または別のリンクの候補 |
| 404 | `NOT_FOUND` | API のパスがない |
| 500 | `INTERNAL_ERROR` | サーバー側の想定外の失敗 |

- ID が UUID の形式でないときは、`400` ではなく、該当するものがない場合と同じエラーを返す。
- 文字数は、前後の空白を除いてから数える。
- `INTERNAL_ERROR` の原因はログに出す。DB のエラーの文面には、店名、住所、位置、URL など渡した値が入ることがあるため、文面を捨て、エラーの種類、SQLSTATE、スタックの位置だけを残す。
- 日本語を含む URL は、正規化するとパーセントエンコードで長くなる。長すぎる値は `normalizedUrl` の一意制約のインデックスに入らないため、正規化後の長さにも上限を設ける。

## アプリのログ

本番では、環境変数 `NODE_DEBUG` に `fetch`、`undici`、`http` を指定しない。すべてを対象にする `*` も使わない。Node.js が通信の詳細を標準エラー出力に出し、アプリの側では値を伏せられないため。

- `fetch`、`undici`、`*` では、通信先の URL が出る。[段階 4](./phase4-instagram.md#meta-への通信)では投稿の URL をクエリに付けて送るため、投稿の URL がログに残る。
- `http` では、Node.js 24.22.1 で URL は出なかった。通信の内部の記録で、出る内容が Node.js の版で変わりうるため、予防として禁止する。

## URL の判別と正規化

ホスト名は完全一致で判定する。`x.com.example.com` のような URL は受け付けない。

| サービス | 受け付ける URL | 正規化後 |
|---|---|---|
| Google Map | `www.google.com`、`google.com`、`www.google.co.jp`、`google.co.jp` の `/maps/place/...`、`/maps/search/...`、`/maps?q=...`、`/maps?cid=...`。`maps.google.com`、`maps.google.co.jp` の `/?q=...`、`/?cid=...`、`/maps?q=...`、`/maps?cid=...` | `https://www.google.com/maps...`。`@緯度,経度,縮尺` の部分と、`q`、`cid`、`ftid`、`api`、`query`、`query_place_id` 以外のクエリを除く |
| Google Map（短縮） | `maps.app.goo.gl/{code}`、`goo.gl/maps/{code}` | クエリを除く。展開はしない |
| X | `x.com`、`twitter.com` とその `www.`・`mobile.` の `/{user}/status/{id}`、`/i/status/{id}`、`/i/web/status/{id}` | `https://x.com/i/status/{id}` |
| Instagram | `www.instagram.com`、`instagram.com` の `/p/{code}`、`/reel/{code}`、`/reels/{code}`、`/tv/{code}`、`/{user}/p/{code}`、`/{user}/reel/{code}` | `https://www.instagram.com/p/{code}/` |

- `http` は `https` に、ホスト名は小文字にそろえ、`#` 以降を除く。残すクエリは名前順に並べる。
- パスの大文字・小文字は区別する。Instagram と短縮 URL のコードは大文字・小文字で別物になる。
- `/maps/place/` と `/maps/search/` は、店名などがパスになくても、`/maps/search/?api=1&query=...` のようにクエリで対象を指していれば受け付ける。
- `ftid` と、`maps.google.com` の `/maps?...` は、[段階 2](./phase2-google-map.md) で加えた。
- `maps.google.co.jp` は、日本の飲食店サイトの古い埋め込みやリンクで使われているため、`maps.google.com` と同じ扱いで受け付ける。
- `/reels/audio/{id}` は投稿ではなく音源のページなので、受け付けない。
- Instagram では、`accounts`、`audio`、`direct`、`explore`、`p`、`reel`、`reels`、`share`、`stories`、`tv` を、大文字・小文字を問わず、ユーザー名や投稿のコードとみなさない。`/explore/p/{code}` などは受け付けない。
- X と Instagram の URL は、末尾に `/photo/1` などが付いていても受け付ける。
- 同じ店舗を指す Google Map の URL が別々の形で届くことがある。段階 1 では別のリンクとして扱い、段階 2 で place ID により店舗を 1 つにまとめる。
- Instagram の `/share/` で始まる URL は、投稿のコードを含まないため受け付けない。`/tv/{code}` は、[段階 4](./phase4-instagram.md) で加えた。
- 公式の埋め込み API では、動画の投稿もリールも `/p/{code}/` で呼べた。

## Prisma スキーマ案

`src/prisma/contract.prisma` に置く。

```prisma
// use prisma-8
capabilities {
  +postgres18
  +postgresDriver
}

enum LinkProvider {
  GOOGLE_MAP
  X
  INSTAGRAM
}

enum LinkStatus {
  PENDING
  NEEDS_CONFIRMATION
  CONFIRMED
  FAILED
}

/// 確定した店舗
model Restaurant {
  id                 Uuid               @id @onCreate(uuid(7))
  googlePlaceId      String?            @unique
  /// place ID を最後に取得・更新した日時
  placeIdRefreshedAt DateTime?
  /// ユーザーの入力値。Google 由来の値は入れない
  name               String?
  /// ユーザーの入力値。Google 由来の値は入れない
  address            String?
  createdAt          DateTime           @default(now())
  updatedAt          temporal.UpdatedAt
  links              RestaurantLink[]

  @@check(expression: sql`"googlePlaceId" IS NOT NULL OR (name IS NOT NULL AND btrim(name) <> '')`, name: "restaurant_place_id_or_name")
}

/// 送られたリンク
model SourceLink {
  id            Uuid               @id @onCreate(uuid(7))
  originalUrl   String
  normalizedUrl String             @unique
  provider      LinkProvider
  status        LinkStatus         @default(PENDING)
  failureReason String?
  createdAt     DateTime           @default(now())
  updatedAt     temporal.UpdatedAt
  candidates    LinkCandidate[]
  restaurants   RestaurantLink[]
}

/// 確認待ちの候補
model LinkCandidate {
  id            Uuid       @id @onCreate(uuid(7))
  sourceLinkId  Uuid
  googlePlaceId String
  /// 0 から 1 の確信度
  confidence    Float?
  createdAt     DateTime   @default(now())
  sourceLink    SourceLink @relation(fields: [sourceLinkId], references: [id], onDelete: Cascade)

  @@unique([sourceLinkId, googlePlaceId])
}

/// 確認済みの紐付け
model RestaurantLink {
  restaurantId Uuid
  sourceLinkId Uuid
  confirmedAt  DateTime   @default(now())
  restaurant   Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Restrict)
  sourceLink   SourceLink @relation(fields: [sourceLinkId], references: [id], onDelete: Cascade)

  @@id([restaurantId, sourceLinkId])
  @@index([sourceLinkId])
}
```

Prisma 8.0.1 と Postgres 18 で、次の点を確認した。

- スキーマから 4 つのテーブルを作れる。
- place ID も店名もない店舗と、店名が空白だけの店舗は登録できない。
- 同じ place ID の店舗は 2 件登録できない。

ロードマップの案からは、`LinkCandidate.googlePlaceId` を必須に変えた。候補に店名を保存しないため、place ID がない候補は画面に何も表示できない。X の投稿からは店名を抽出しないことにしたため、X のリンクでも候補は作らない（[段階 3](./phase3-x.md)）。

## Postgres のログ

Postgres のログには、エラーや遅いクエリの記録と一緒に、URL、店名、住所、位置、検索語が入ることがある。ローカルの `compose.yaml` と本番の両方で、次のように設定する。

| 設定 | 値 | 防げること |
|---|---|---|
| `log_error_verbosity` | `terse` | 制約違反などの詳細（DETAIL）に、重複した値や行の中身が残る |
| `log_parameter_max_length` | `0` | 遅いクエリやすべてのクエリの記録を有効にしたときに、クエリに渡した値が残る |

- どちらも変更には管理者の権限が要る。本番のサービスは、この 2 つを設定できるものを選ぶ。
- `log_parameter_max_length_on_error` は既定の `0` のままにする。エラーのときに、クエリに渡した値を残さないため。
- 型変換のエラーのように、文面そのものに値が入るものは、この設定では防げない。本番では、Postgres のログを見られる人と保存期間を絞る。
- エラーをまったく記録しない設定（`log_min_messages` を `fatal` にするなど）は使わない。アプリのログでも文面を捨てているため、障害の原因を追えなくなる。

## 完了条件

- [x] 3 サービスの URL を判別でき、対応外の URL を `UNSUPPORTED_URL` で弾ける。
- [x] 表記の違う同じ投稿の URL を 2 回登録しても、リンクが 1 件になる。
- [x] 手入力した店舗が、確認 API を呼んだ後に初めて保存される。
- [x] 1 つのリンクに複数の店舗を紐付けられる。
- [x] テスト用に入れた候補を選ぶと、同じ place ID の店舗が重複せずに保存される。
- [x] 確認 API を同時に 2 回呼んでも、店舗が二重に保存されない。
- [x] 途中で失敗したとき、店舗も紐付けも残らない。
- [x] 上記を Postgres を使った自動テストで確かめられる。

## ロードマップの未決事項の扱い

次の 3 点は段階 1 では対応しない。いずれも、任意の項目や API の追加で後から対応できる見込み。

| 未決事項 | 段階 1 での扱い |
|---|---|
| Google Map にない店舗の重複 | 別の店舗として保存する |
| 後から Google Map に載った店舗 | `googlePlaceId` は空のままにする |
| 手入力した店舗の位置 | 住所だけを任意で受け取る。緯度経度は持たない |

認証を加える段階では、リンクと店舗を全ユーザーで共有するか、確認結果をユーザーごとに持つかを決める必要がある。この仕様では、最初に確認した人の結果がリンク全体の結果になる。

## 参照

- [Prisma ORM のリリース状況](https://www.prisma.io/docs/orm/release-status)
- [Prisma 7 からの変更点](https://www.prisma.io/docs/orm/coming-from-prisma-orm-7)
- [Prisma の NestJS ガイド](https://www.prisma.io/docs/guides/nestjs)
