# PoC ロードマップ：リンクからレストランを特定して保存する

最終更新: 2026-12-25

## 目的

Instagram・Google Map・X のリンクからレストランの候補を出し、ユーザーが確認した店舗を DB に保存できることを確かめる。

技術スタックは NestJS、Prisma ORM、Postgres とする。インフラ設計は PoC の後に行う。

## 決定事項

- **保存はユーザーの確認後に完了する。** 解析結果は候補として扱い、ユーザーが店舗名などを確認・修正するまで店舗として確定しない。
- **店舗の主キーは独自の ID とする。** Google Map に存在しない店舗も登録できるように、Google の place ID は任意の外部 ID として持つ。
- **店名・住所・位置の土台は Overture Maps とする。** 無料で保存できる店舗データを取り込み、ユーザーに選んでもらう。詳細は[店舗データの仕様書](./overture-places.md)に定める。
- **実装は Google Map、X、Instagram の順に進める。** 店舗を特定しやすいものから始め、照合と確認の仕組みを後続で使い回す。

## 保存までの流れ

1. ユーザーがリンクを送る。
2. サービスを判別し、URL を正規化する。
3. 店舗の候補を出す。ユーザーは、取り込んだ店舗データも店名と場所で検索できる。
4. ユーザーが店舗を選ぶか、内容を修正する。どちらにもない店舗は手入力で登録する。
5. 確認された内容で店舗を保存し、リンクと紐付ける。

## 外部サービスの制約

2026-12-25 に公式ドキュメントで確認した内容。

| サービス | 取得手段 | 制約 |
|---|---|---|
| Google Map | Places API | place ID は無期限に保存できる。緯度経度のキャッシュは 30 日まで。店名・住所の複製保存は不可 |
| X | oEmbed（認証不要。HTML 内に本文を含む） | X API を使う場合、投稿の読み取りは 1 件 $0.005 |
| Instagram | oEmbed | 埋め込み表示専用。メタデータや投稿内容の抽出・保存は禁止 |

この制約から、次のように設計する。

- Google 由来の店名・住所は DB に複製せず、表示時に Places API から取得する。
- DB に保存する店名・住所は、ユーザーが入力したものと Overture のものに限る。
- Instagram は投稿を埋め込みで表示し、店舗名はユーザーに入力してもらう。

## データモデル案

| モデル | 主な項目 | 役割 |
|---|---|---|
| `Restaurant` | `id`（UUID、主キー）、`googlePlaceId`（任意、一意）、`placeIdRefreshedAt`（任意）、`overtureId`（任意、一意）、`name`（任意）、`address`（任意）、`latitude`・`longitude`（任意） | 確定した店舗 |
| `SourceLink` | `id`、`originalUrl`、`normalizedUrl`（一意）、`provider`、`status`、`failureReason` | 送られたリンク |
| `LinkCandidate` | `id`、`sourceLinkId`、`googlePlaceId`（任意）、`confidence` | 確認待ちの候補 |
| `RestaurantLink` | `restaurantId`、`sourceLinkId`、`confirmedAt` | 確認済みの紐付け |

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
| 3. X | 本文の取得、LLM による店名・地域の抽出、Places API での照合 | 候補 3 件以内に正解が入る割合が 80% 以上 |
| 4. Instagram | 投稿の埋め込み表示、入力された店名での店舗データの検索 | 投稿内容を抽出・保存せずに、店舗の確認と保存まで完了できる |
| 5. 判定 | 正解率、1 件あたりの費用、失敗理由のまとめ | 本開発に進むか判断できる |

正解率の目標は仮の値で、段階 0 の結果を見て見直す。

## 対象外

- 食べログ、TikTok
- 地図・リストの画面、認証、SNS 機能
- インフラ設計

## 未決事項

- Google Map にない店舗が重複して登録されたとき、どう見つけて統合するか。
- 手入力した店舗が後から Google Map に載ったとき、どう place ID を紐付けるか。
- 手入力した店舗の位置を、地図上でどう指定してもらうか。
- X の投稿本文を LLM で処理し、抽出結果を保存することが X の規約上問題ないか。段階 3 の前に確認する。
- Google の情報を Google 以外の地図に表示できるか。地図画面の設計前に利用規約を確認する。

## 参照

- [Places API のポリシー](https://developers.google.com/maps/documentation/places/web-service/policies)
- [Place ID](https://developers.google.com/maps/documentation/places/web-service/place-id)
- [Overture Maps の Places](https://docs.overturemaps.org/guides/places/)
- [Instagram oEmbed](https://developers.facebook.com/docs/instagram-platform/oembed/)
- [X API の料金](https://docs.x.com/x-api/getting-started/pricing)
- [X oEmbed API](https://docs.x.com/x-for-websites/oembed-api)
