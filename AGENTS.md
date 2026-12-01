# AGENTS.md

このリポジトリでコードを変えるときのルール。手順の詳しい説明は README と docs/ にあり、ここでは守ることだけを書く。

- 構成と設計: [docs/architecture.md](./docs/architecture.md)、実行環境: [docs/infrastructure.md](./docs/infrastructure.md)
- 起動と開発の手順、scripts の一覧: [docs/development.md](./docs/development.md)

## 変更を終える前に

次を流して、すべて通してから終える。`test:db` は先に `npm run db:up` が必要。

```sh
npm run check:fix
npm run typecheck
npm test
npm run test:db
```

## コード

- Route → Service → Repository の順に呼ぶ。Service は `getDb()` でDBを取り、Repository は `Executor`（`src/db/client.ts`）を引数で受け取る。トランザクションの中では `tx` を Repository に渡す。
- DBの接続や I/O のオブジェクトを、モジュールのトップレベルに持たない。staging の Cloudflare Workers では、リクエストをまたいで使い回すと動かない。DBは必ず `getDb()` から取る。
- 実行環境（ローカル・Workers・Lambda）で分かれるのはエントリポイント（`src/server.ts`・`src/worker.ts`・`src/lambda.ts`）だけにする。環境ごとの違いは環境変数で受け取り、アプリのコードに環境判定の分岐を作らない。

## DBのスキーマ

- `src/db/schema.ts` を変えたら `npm run db:generate` でマイグレーションを作り、`src/db/migrations/` の SQL と `meta/` をすべてコミットする。
- マージ済みのマイグレーションは編集も再生成もしない。直すときは新しいマイグレーションを足す。
- `dev` にマージされると、マイグレーションは staging の DB に自動で流れる。既存のデータを消す変更や、戻せない変更は PR に書く。
- seed（`src/db/seed.ts`）は何度流しても同じ状態になるように保つ。

## API

- ルートやスキーマ（`src/routes/`、`src/schemas/`）を変えたら `npm run openapi` を流し、`docs/openapi.json` をコミットする。管理画面と Flutter アプリがこのファイルからコードを生成する。

## テスト

- DBを使わないテストは `tests/`、DBにつなぐテストは `tests/db/` に置く。
- DBはモックしない。`tests/db/` のテストは `tests/db/helpers.ts` の `testDb()` でテスト用DBにつなぎ、初期データが要るときはテストの中で `seed(db)` を呼ぶ。

## 秘密情報と staging

- `.env` は読まない。必要な環境変数の名前はユーザーに聞く。
- 接続文字列やトークンの値を、コマンドの出力・ログ・コミット・PR に出さない。
- 次の操作は、ユーザーの確認を取ってから行う。
  - staging の DB（Neon）へのマイグレーションや seed
  - `wrangler deploy`、`wrangler secret`、`wrangler rollback`
  - GitHub の Environment や Secrets の変更

## Git

- PR は `dev` ブランチに向けて出す。
- 頼まれていない commit や push はしない。

## ドキュメントの置き場所

| 内容 | 書く場所 |
| --- | --- |
| 概要・staging の URL・最小限の起動手順 | README（短く保つ） |
| 起動と開発の詳しい手順・scripts の一覧 | docs/development.md |
| 設計・実行環境・運用の手順（デプロイ、Secrets、戻し方） | docs/ のほかのファイル |
| コードを変えるときのルール | このファイル |
