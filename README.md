# hang

Instagram・Google Map・X のリンクからレストランを特定し、ユーザーが確認した店舗を保存する PoC です。

- [ロードマップ](docs/roadmap.md)
- [段階 1（土台）の仕様書](docs/phase1-foundation.md)
- [段階 2（Google Map）の仕様書](docs/phase2-google-map.md)
- [店舗データ（Overture Maps）の仕様書](docs/overture-places.md)
- [段階 3（X）の仕様書](docs/phase3-x.md)
- [段階 4（Instagram）の仕様書](docs/phase4-instagram.md)

Google Map のリンクから店舗の候補を出し、確認した店舗を保存できます。Instagram は投稿の埋め込みを表示でき、X は URL の判別・登録ができます。どのリンクでも、取り込んだ店舗データから選んだ店舗と、手入力した店舗を保存できます。

## 必要なもの

- Node.js 24.11 以上
- Docker（Postgres 18 を動かすため）
- Google Maps Platform の API キー。Places API (New) を有効にし、キーの用途もそれだけに制限します

## 起動

```bash
npm ci
cp .env.example .env
npm run db:up       # Postgres を起動する
npm run db:migrate  # マイグレーションを適用する
npm run build
GOOGLE_MAPS_API_KEY="$(API キーを取り出すコマンド)" npm start  # http://localhost:3000
```

API キーは `.env` などのファイルに書かず、パスワード管理ツールから起動時に渡してください。macOS のキーチェーンに `hang-places-api-key` という名前で入れた場合は、`security find-generic-password -s hang-places-api-key -w` で取り出せます。設定されていなければ起動しません。

Postgres は、ほかのプロジェクトとぶつかりにくい `127.0.0.1:57318` で待ち受けます。変えるときは `HANG_DB_PORT=<ポート番号> npm run db:up` で起動し、`.env` の 2 つの URL も直します。止めるときは `npm run db:down` を使います。データは残ります。

## 使い方

```bash
# リンクを登録する
curl http://localhost:3000/links -H 'Content-Type: application/json' \
  -d '{"url":"https://x.com/example/status/1234567890?s=20"}'

# Google Map のリンクを登録し、店舗の候補を出す
curl http://localhost:3000/links -H 'Content-Type: application/json' \
  -d '{"url":"https://maps.app.goo.gl/<コード>"}'

# 状態と、候補の店名・住所を見る
curl http://localhost:3000/links/<id>

# Instagram の投稿の埋め込みを取得する
curl http://localhost:3000/links/<id>/embed

# 候補を選んで保存する
curl http://localhost:3000/links/<id>/confirm -H 'Content-Type: application/json' \
  -d '{"restaurants":[{"type":"candidate","candidateId":"<候補の id>"}]}'

# 手入力した店舗を保存する
curl http://localhost:3000/links/<id>/confirm -H 'Content-Type: application/json' \
  -d '{"restaurants":[{"type":"manual","name":"テスト食堂","address":"東京都渋谷区"}]}'

# 取り込んだ店舗から選んで保存する。overtureId は POST /places/search の結果の id
curl http://localhost:3000/links/<id>/confirm -H 'Content-Type: application/json' \
  -d '{"restaurants":[{"type":"overture","overtureId":"<店舗の id>"}]}'
```

`overture` には、同じ店だと確かめた Google の候補の `candidateId` と、直した `name`・`address` を添えられます。省略した店名・住所には Overture の値が入ります。同じ店舗がすでに保存されていれば、その店舗を使います。規則は[仕様書](docs/overture-places.md#保存する店舗)にあります。

`GET /links/:id` は、確認前の候補と、店名を保存していない店舗の店名・住所を、毎回 Google から取得します。確認済みのリンクの候補は Google に問い合わせず、`place` を `null` にします。店名を保存している店舗も同じで、`name` と `address` を返します。月 5,000 回を超えると課金されるため、繰り返し呼ぶときは注意してください。店舗の候補を出す処理は無料です。

`GET /links/:id/embed` は、Instagram の公式の oEmbed から毎回取得した `html` を、保存せずに返します。API キーは要りません。表示できないときも `200` で、`html` を `null` にして `reason` に理由を入れます。画面に表示するときの決まりは[仕様書](docs/phase4-instagram.md#画面を作るときの決まり)にあります。

解析に失敗したリンク（`FAILED`）は、同じ URL を `POST /links` にもう一度送るとやり直します。

## 店舗データの取り込み

[Overture Maps](https://docs.overturemaps.org/guides/places/) から日本の飲食店を取り込みます。版は[公開予定の一覧](https://docs.overturemaps.org/release-calendar/)で確かめてください。公開されているのは最新の 2 版ほどです。

```bash
npm run db:migrate
npm run build
npm run overture:import -- 2026-12-16.0
```

- 約 100 万件を公開の S3 から読みます。API キーも AWS のアカウントも要りません。初回は、S3 を読むための DuckDB の拡張機能（httpfs）もダウンロードします。
- 新しい版では、店舗を追加・上書きし、なくなった店舗には `missingSince` を付けます。同じ版をもう一度取り込んでも、データは変わりません。
- 件数や ID が前回より 10% 以上減るか、内容に問題があれば中止します。中止しても途中で失敗しても、前回のデータが残ります。
- 件数の差が正しいと確かめたときと、前回より古い版に戻すときは、`--force` を付けます。
- 結果と失敗の理由は `OvertureImport` テーブルに残ります。

取り込んだ店舗は、`POST /places/search` で検索できます。Google には問い合わせません。

```bash
# 店名で検索する（全国）
curl http://localhost:3000/places/search -H 'Content-Type: application/json' \
  -d '{"query":"テスト食堂"}'

# 地点の近くを、検索語なしで近い順に出す
curl http://localhost:3000/places/search -H 'Content-Type: application/json' \
  -d '{"near":{"latitude":35.0,"longitude":135.0,"radiusMeters":1000}}'

# 市区町村名で絞る
curl http://localhost:3000/places/search -H 'Content-Type: application/json' \
  -d '{"query":"テスト食堂","locality":"渋谷区"}'
```

- `query` を空白で区切ると、すべての語を含む店舗を、語順を問わずに探します。
- 20 件まで返します。並び順や、同じ店名の店舗をまとめる規則は[仕様書](docs/overture-places.md#検索post-placessearch)にあります。
- 利用者の位置が URL やアクセスログに残らないよう、`POST` で送ります。検索語と位置はログに出しません。

## テスト

```bash
npm run db:up
npm test            # すべて
npm run test:unit   # URL の正規化、Google Map の解析、評価の入力とまとめ、店名の正規化（Postgres は不要）
npm run test:api    # Postgres を使う API・取り込み・店舗検索のテストだけ
```

Postgres を使うテストは、`TEST_DATABASE_URL` の DB を毎回作り直してから、コミットされているマイグレーションを適用します。開発用の DB には触りません。

どのテストも外部とは通信せず、API キーも要りません。Google の応答は `test/fake-google.ts` で、Meta の応答は `test/instagram.test.ts` の中で代用し、Overture のデータは `test/overture-parquet.ts` で架空の店舗の Parquet を作ります。

このほか、CI では `npm run lint`、`npm run typecheck`、`npm run build` も実行します。

## 正解率の評価

実際のリンクで Google Map の正解率を測ります。1 行目を見出しとし、ケース ID、URL、正解の place ID を順に並べた CSV を用意してください。実リンクを含むので、入力も出力もリポジトリの外に置きます。

```bash
npm run build
npm run evaluate -- --check <入力の CSV>  # 通信せずに入力だけを検査する。API キーは要らない
GOOGLE_MAPS_API_KEY="$(API キーを取り出すコマンド)" npm run evaluate -- <入力の CSV> <出力の CSV>
```

`--check` は、ケース ID・URL・place ID の重複と place ID の形式を確かめ、件数を集計します。誤りがあれば終了コード 1 で終わります。「確認が必要」は、正しい場合もあるため人が判断してください。4 列目以降は読まないので、メモに使えます。

正解率と件数を画面に出し、評価表の「結果」シートに貼れる CSV を書き出します。列の意味は[仕様書](docs/phase2-google-map.md#テストと評価)にあります。店名・住所は取得しないため、費用はかかりません。

## Instagram と X の評価

投稿を見て店舗を保存できるかと、その手間を、評価専用のページで測ります。普段のアプリとは別に起動し、`127.0.0.1` だけで待ち受けます。外部には公開しないでください。担当者の番号を選ぶだけで、本人かどうかは確かめません。

### 準備

評価専用の DB を作ります。名前は `_evaluate` で終わらせてください。`EVALUATE_DATABASE_URL` がなければ起動せず、`DATABASE_URL` は使いません。

```bash
npm run db:up
npm run build
export EVALUATE_DATABASE_URL="postgresql://hang:hang@127.0.0.1:57318/hang_evaluate"
docker compose exec postgres createdb -U hang hang_evaluate
DATABASE_URL="$EVALUATE_DATABASE_URL" npx prisma db migrate --no-advance-ref
DATABASE_URL="$EVALUATE_DATABASE_URL" npm run overture:import -- 2026-12-16.0
```

入力の CSV は、1 行目を見出しにし、次の順に列を並べます。リポジトリの外に置いてください。

| 列 | 内容 |
|---|---|
| ケースID | 40 文字までの英数字・`-`・`_`。サーバーのログに出る |
| URL | Instagram か X の投稿 |
| 正解 | 空でもよい。読み捨てるので、ブラウザにも記録にも渡らない |
| 担当者 | 1〜999 の番号。練習に使う投稿の 1 件だけは `練習` にする |
| 送った人 | 任意。リンクを送った人の番号。担当者と同じなら誤りにする |

### 起動

```bash
npm run evaluate:page -- <入力の CSV> <記録のフォルダー>  # http://127.0.0.1:3100
```

入力に誤りがあれば、行番号を出して止まります。ポートは `EVALUATE_PORT` で変えられます。Google とは通信しないため、API キーは要りません。止めてから同じ引数で起動し直すと、続きから始められます。

友人に渡す前に、次を確かめます。

- 自分用の別の DB と記録のフォルダーで、同意から最後の回答まで通す。
- 練習の投稿が表示され、集計に使うケースと重なっていない。
- 担当者の番号を伝える。Instagram と X に閲覧データが送られることも、先に伝える。

### 記録とまとめ

操作のたびに、記録のフォルダーの `records.jsonl` に 1 行ずつ追記します。列の意味と、時間の測り方は[仕様書](docs/phase4-instagram.md#評価用のページ)にあります。

```bash
npm run evaluate:summary -- <記録のフォルダー> <まとめの出力先のフォルダー>
```

`cases.csv`（評価するケース）、`practice.csv`（練習）、`evaluators.csv`（担当者ごとの最後の回答）を書き出します。すでにあるファイルは上書きしません。

### 片付け

評価のページを止め、要る CSV を別の場所に移してから消します。

```bash
docker compose exec postgres dropdb -U hang hang_evaluate
rm -r <記録のフォルダー>  # 検索した語と回答が入っている
```

## スキーマの変更

Prisma ORM 8 を使っています。7 以前とは書き方が違い、`schema.prisma` と `@prisma/client` はありません。

1. `src/prisma/contract.prisma` を編集する。
2. `npm run contract:emit` で `contract.json` と `contract.d.ts` を作り直す。
3. `npm run migration:plan -- --name <名前>` でマイグレーションを作り、中身を確かめる。
4. `npm run db:migrate` で開発用の DB に適用する。
5. `src/prisma/` と `migrations/` の変更をすべてコミットする。

`migrations/app/refs/db.json` は、次のマイグレーションの起点です。`npm run db:migrate` が更新します。
