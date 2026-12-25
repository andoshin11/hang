# hang

Instagram・Google Map・X のリンクからレストランを特定し、ユーザーが確認した店舗を保存する PoC です。

- [ロードマップ](docs/roadmap.md)
- [段階 1（土台）の仕様書](docs/phase1-foundation.md)
- [段階 2（Google Map）の仕様書](docs/phase2-google-map.md)
- [店舗データ（Overture Maps）の仕様書](docs/overture-places.md)

いまは段階 2 で、Google Map のリンクから店舗の候補を出し、確認した店舗を保存できます。X と Instagram は、URL の判別・登録と、手入力した店舗の保存だけができます。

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

# 候補を選んで保存する
curl http://localhost:3000/links/<id>/confirm -H 'Content-Type: application/json' \
  -d '{"restaurants":[{"type":"candidate","candidateId":"<候補の id>"}]}'

# 手入力した店舗を保存する
curl http://localhost:3000/links/<id>/confirm -H 'Content-Type: application/json' \
  -d '{"restaurants":[{"type":"manual","name":"テスト食堂","address":"東京都渋谷区"}]}'
```

`GET /links/:id` は、候補と店舗の店名・住所を毎回 Google から取得します。月 5,000 回を超えると課金されるため、繰り返し呼ぶときは注意してください。店舗の候補を出す処理は無料です。

解析に失敗したリンク（`FAILED`）は、同じ URL を `POST /links` にもう一度送るとやり直します。

## テスト

```bash
npm run db:up
npm test            # すべて
npm run test:unit   # URL の正規化、Google Map の解析、評価（Postgres は不要）
npm run test:api    # Postgres を使う API テストだけ
```

API テストは、`TEST_DATABASE_URL` の DB を毎回作り直してから、コミットされているマイグレーションを適用します。開発用の DB には触りません。

どのテストも外部とは通信せず、API キーも要りません。Google の応答は `test/fake-google.ts` で代用します。

このほか、CI では `npm run lint`、`npm run typecheck`、`npm run build` も実行します。

## 正解率の評価

実際のリンクで Google Map の正解率を測ります。1 行目を見出しとし、ケース ID、URL、正解の place ID を順に並べた CSV を用意してください。実リンクを含むので、入力も出力もリポジトリの外に置きます。

```bash
npm run build
GOOGLE_MAPS_API_KEY="$(API キーを取り出すコマンド)" npm run evaluate -- <入力の CSV> <出力の CSV>
```

正解率と件数を画面に出し、評価表の「結果」シートに貼れる CSV を書き出します。列の意味は[仕様書](docs/phase2-google-map.md#テストと評価)にあります。店名・住所は取得しないため、費用はかかりません。

## スキーマの変更

Prisma ORM 8 を使っています。7 以前とは書き方が違い、`schema.prisma` と `@prisma/client` はありません。

1. `src/prisma/contract.prisma` を編集する。
2. `npm run contract:emit` で `contract.json` と `contract.d.ts` を作り直す。
3. `npm run migration:plan -- --name <名前>` でマイグレーションを作り、中身を確かめる。
4. `npm run db:migrate` で開発用の DB に適用する。
5. `src/prisma/` と `migrations/` の変更をすべてコミットする。

`migrations/app/refs/db.json` は、次のマイグレーションの起点です。`npm run db:migrate` が更新します。
