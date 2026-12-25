# hang

Instagram・Google Map・X のリンクからレストランを特定し、ユーザーが確認した店舗を保存する PoC です。

- [ロードマップ](docs/roadmap.md)
- [段階 1（土台）の仕様書](docs/phase1-foundation.md)

いまは段階 1 で、URL の判別・登録と、手入力した店舗の保存ができます。外部サービスへの通信は行いません。

## 必要なもの

- Node.js 24.11 以上
- Docker（Postgres 18 を動かすため）

## 起動

```bash
npm ci
cp .env.example .env
npm run db:up       # Postgres を起動する
npm run db:migrate  # マイグレーションを適用する
npm run build
npm start           # http://localhost:3000
```

Postgres は、ほかのプロジェクトとぶつかりにくい `127.0.0.1:57318` で待ち受けます。変えるときは `HANG_DB_PORT=<ポート番号> npm run db:up` で起動し、`.env` の 2 つの URL も直します。止めるときは `npm run db:down` を使います。データは残ります。

## 使い方

```bash
# リンクを登録する
curl http://localhost:3000/links -H 'Content-Type: application/json' \
  -d '{"url":"https://x.com/example/status/1234567890?s=20"}'

# 状態を見る
curl http://localhost:3000/links/<id>

# 店舗を確認して保存する
curl http://localhost:3000/links/<id>/confirm -H 'Content-Type: application/json' \
  -d '{"restaurants":[{"type":"manual","name":"テスト食堂","address":"東京都渋谷区"}]}'
```

## テスト

```bash
npm run db:up
npm test            # すべて
npm run test:unit   # URL の正規化だけ（Postgres は不要）
npm run test:api    # Postgres を使う API テストだけ
```

API テストは、`TEST_DATABASE_URL` の DB を毎回作り直してから、コミットされているマイグレーションを適用します。開発用の DB には触りません。

このほか、CI では `npm run lint`、`npm run typecheck`、`npm run build` も実行します。

## スキーマの変更

Prisma ORM 8 を使っています。7 以前とは書き方が違い、`schema.prisma` と `@prisma/client` はありません。

1. `src/prisma/contract.prisma` を編集する。
2. `npm run contract:emit` で `contract.json` と `contract.d.ts` を作り直す。
3. `npm run migration:plan -- --name <名前>` でマイグレーションを作り、中身を確かめる。
4. `npm run db:migrate` で開発用の DB に適用する。
5. `src/prisma/` と `migrations/` の変更をすべてコミットする。

`migrations/app/refs/db.json` は、次のマイグレーションの起点です。`npm run db:migrate` が更新します。
