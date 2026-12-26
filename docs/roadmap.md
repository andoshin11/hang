# PoC ロードマップ：リンクからレストランを特定して保存する

最終更新: 2026-12-26

## 目的

Instagram・Google Map・X のリンクからレストランの候補を出し、ユーザーが確認した店舗を DB に保存できることを確かめる。

技術スタックは NestJS、Prisma ORM、Postgres とする。インフラ設計は PoC の後に行う。

## いまの状況

リンクの登録から、店舗の検索、確認、保存までの API ができた。実際の Google Map のリンク 1 件と取り込んだ店舗データで、登録から表示まで通ることも確かめた。Instagram の投稿の埋め込みを返す API もでき、実際のブラウザで表示を確かめた。X は、作り終えた機能と公式の埋め込みで足りるため、アプリのコードを変えずに進める。残りは、実際のリンクでの精度の測定。

段階の番号は変えず、段階 4（Instagram）を段階 3（X）より先に進めた。

| 段階 | 状況 | 残り |
|---|---|---|
| 0. 検証準備 | 進行中 | 評価用リンクと正解の収集。評価用コマンドと、入力の検査はできた |
| 1. 土台 | 完了 | なし |
| 2. Google Map | 実装済み | 正解率の測定 |
| 2b. 店舗データ | 取り込み、検索、確認まで実装済み | 検索で見つかる割合の測定、月次更新、出典の表示 |
| 4. Instagram | 実装済み。評価用のページもできた | 実際の投稿での評価 |
| 3. X | 仕様書を作成。URL の判別と登録、店舗の検索と確認はできる。評価用のページもできた | 実際の投稿での評価 |
| 5. 判定 | 未着手 | 段階 0〜4 の結果のまとめ |

## 決定事項

- **保存はユーザーの確認後に完了する。** 解析結果は候補として扱い、ユーザーが店舗名などを確認・修正するまで店舗として確定しない。
- **店舗の主キーは独自の ID とする。** Google Map に存在しない店舗も登録できるように、Google の place ID は任意の外部 ID として持つ。
- **店名・住所・位置の土台は Overture Maps とする。** 無料で保存できる店舗データを取り込み、ユーザーに選んでもらう。詳細は[店舗データの仕様書](./overture-places.md)に定める。
- **Instagram と X の投稿は公式の埋め込みで表示し、店名はユーザーに入力してもらう。** 規約により、投稿の内容は抽出も保存もしない。
- **実装は Google Map、Instagram、X の順に進める。** Instagram は、作り終えた店舗の検索と確認をそのまま使える。X も同じ方式で進める。

## 保存までの流れ

1. ユーザーがリンクを送る。
2. サービスを判別し、URL を正規化する。
3. 店舗の候補を出す。ユーザーは、取り込んだ店舗データも店名と場所で検索できる。
4. ユーザーが店舗を選ぶか、内容を修正する。どちらにもない店舗は手入力で登録する。
5. 確認された内容で店舗を保存し、リンクと紐付ける。

## 外部サービスの制約

2026-12-25 に公式ドキュメントで確認した内容。Instagram と X は 2026-12-26 に確認し直した。

| サービス | 取得手段 | 制約 |
|---|---|---|
| Google Map | Places API | place ID は無期限に保存できる。緯度経度のキャッシュは 30 日まで。店名・住所の複製保存は不可。Google 以外の地図と組み合わせられない |
| X | 公式の埋め込み（認証不要。投稿の ID だけで表示できる） | 埋め込みにも開発者契約が適用される。投稿の分析には X の明示の承認が必要で、派生物の作成と第三者への提供は原則禁止 |
| Instagram | oEmbed（認証不要） | 埋め込み表示専用。メタデータや投稿内容の抽出・保存は禁止 |

この制約から、次のように設計する。

- Google 由来の店名・住所は DB に複製しない。表示時に Places API から取得するのは、確認前の候補と、自社の DB に店名がない店舗だけにする。
- DB に保存する店名・住所は、ユーザーが入力したものと Overture のものに限る。
- Instagram と X は投稿を埋め込みで表示し、店舗名はユーザーに入力してもらう。

## データモデル

実装済みの主な項目。すべての項目は `src/prisma/contract.prisma` にある。

| モデル | 主な項目 | 役割 |
|---|---|---|
| `Restaurant` | `id`（UUID、主キー）、`googlePlaceId`（任意、一意）、`placeIdRefreshedAt`（任意）、`overtureId`（任意、一意）、`name`（任意）、`address`（任意）、`latitude`・`longitude`（任意） | 確定した店舗 |
| `SourceLink` | `id`、`originalUrl`、`normalizedUrl`（一意）、`provider`、`status`、`failureReason` | 送られたリンク |
| `LinkCandidate` | `id`、`sourceLinkId`、`googlePlaceId`、`confidence`、`source` | 確認待ちの候補 |
| `RestaurantLink` | `restaurantId`、`sourceLinkId`、`confirmedAt` | 確認済みの紐付け |
| `OverturePlace` | `id`（Overture の ID）、`name`、`searchNames`、`address`、`latitude`・`longitude`、`missingSince` | 検索用の店舗一覧 |
| `OvertureImport` | `release`、`status`、件数 | 取り込みの記録 |

- `name` と `address` はユーザーの入力値か Overture の値。`googlePlaceId` がない店舗では `name` を必須にする。
- 1 つの投稿が複数の店舗を紹介することがあるため、店舗とリンクは多対多にする。
- `SourceLink.status` は `PENDING`、`NEEDS_CONFIRMATION`、`CONFIRMED`、`FAILED` とする。

## ロードマップ

| 段階 | 作るもの | 完了条件 |
|---|---|---|
| 0. 検証準備 | 各サービス 30 件の実 URL と正解の店舗、評価表。Google Map にない店舗も含める | 正解率を測れる |
| 1. 土台 | NestJS、Prisma、Postgres の構成、リンク登録 API、確認 API、URL の判別と重複排除 | 3 サービスの URL を判別でき、手入力した店舗を確認後に保存できる |
| 2. Google Map | 短縮 URL の展開、place ID の特定 | 正解率 95% 以上。同じ place ID の店舗が重複しない |
| 2b. 店舗データ | Overture の取り込みと月次更新、店舗の検索、確認 API での選択 | 評価用リンクの店舗の 70% 以上が、検索結果の 20 件以内に出る |
| 4. Instagram | 投稿の埋め込み表示、入力された店名での店舗データの検索 | 投稿内容を抽出・保存せずに、店舗の確認と保存まで完了できる |
| 3. X | 投稿の埋め込み表示、入力された店名での店舗データの検索 | 本文を取得・抽出・保存せずに、店舗の確認と保存まで完了できる |
| 5. 判定 | 正解率、1 件あたりの費用、失敗理由のまとめ | 本開発に進むか判断できる |

正解率の目標は仮の値で、段階 0 の結果を見て見直す。段階 1、2、2b、3、4 の詳細は、それぞれ[土台](./phase1-foundation.md)、[Google Map](./phase2-google-map.md)、[店舗データ](./overture-places.md)、[X](./phase3-x.md)、[Instagram](./phase4-instagram.md) の仕様書に定める。

### 次に進めること

次の順番は提案。

| 順番 | 作業 | 必要なもの |
|---|---|---|
| 1 | 評価用リンクを集め、段階 2 の正解率と、段階 2b の検索で見つかる割合を測る | 実際のリンクと正解。人が集める |
| 2 | 実際の投稿で、段階 4（Instagram）と段階 3（X）を同じ方法で、[評価用のページ](./phase4-instagram.md#評価用のページ)を使って評価する | 1 で集めた Instagram と X のリンク |
| 3 | Overture の次の版で月次更新を確かめ、保存済みの店舗と内容が食い違う件数を記録する | 次の版の公開。公開から 2 週間以内に取り込む |
| 4 | 段階 5 の判定をまとめる | 1 と 2 の結果 |

1 と 2 の結果が目標を大きく下回ったら、段階 5 に進む前に、候補の出し方と店舗データを見直す。

## PoC の後

段階 5 で本開発に進むと決めたら、着手する順番を決める。

- 会員登録、地図・リストの画面、リストの公開
- [食事会の募集機能](./invitations.md)。最初の「試用」は開発が要らないため、PoC と並行して始められる
- 食べログ、TikTok のリンク
- インフラ設計。店舗データの定期的な取り込みと、同時に使ったときの検索の速さの確認を含む。[Postgres のログの設定](./phase1-foundation.md#postgres-のログ)も満たす

## 対象外

- 食べログ、TikTok
- 地図・リストの画面、認証、SNS 機能
- インフラ設計

## 未決事項

段階 5 の判定で決めること:

- 店名を入力してもらう手間を、ユーザーが許容できるか。許容できなければ、X の本文からの自動の抽出について X に問い合わせる。

公開の前に確認すること:

- 飲食店の一覧を主な機能とするアプリで、Google の内容を表示してよいか。
- place ID と Overture の ID を、同じ店舗に並べて保存してよいか。PoC では並べて保存する。
- Instagram と X の埋め込みによる閲覧データの収集を、利用者にどう説明し、同意を得るか。
- X の投稿について、投稿者から削除を求められたときの手順をどうするか。

画面の設計で決めること:

- 地図に何を使うか。Google 以外の地図では、Google の内容を同じ画面に出せない。
- 手入力した店舗の位置を、地図上でどう指定してもらうか。

店舗の重複について決めること:

- 別々に保存された同じ店舗を、どう見つけて統合するか。
- 手入力した店舗に、後から place ID や Overture の ID をどう紐付けるか。

## 参照

- [Places API のポリシー](https://developers.google.com/maps/documentation/places/web-service/policies)
- [Place ID](https://developers.google.com/maps/documentation/places/web-service/place-id)
- [Overture Maps の Places](https://docs.overturemaps.org/guides/places/)
- [Instagram oEmbed](https://developers.facebook.com/docs/instagram-platform/oembed/)
- [X の埋め込み](https://docs.x.com/x-for-websites/embedded-posts/overview)
- [X 開発者契約](https://docs.x.com/developer-terms/agreement)
