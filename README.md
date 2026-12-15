# TomayakenBackend

避難所DX のバックエンド。Hono + Drizzle + PostgreSQL で作っている。

| ドキュメント | 内容 |
| --- | --- |
| [docs/](./docs/README.md) | 設計書（全体設計・DB・API・実行環境） |
| [docs/development.md](./docs/development.md) | 起動と開発の詳しい手順、scripts の一覧 |
| [AGENTS.md](./AGENTS.md) | コードを変えるときのルール（コーディングエージェントもこれを読む） |

## staging 環境

`dev` ブランチの最新が、Cloudflare Workers の staging 環境で動いている。管理画面やアプリを開発するときは、バックエンドをローカルで起動せずにこちらを使える。

| | URL |
| --- | --- |
| API のベース URL | <https://tomayaken-backend-staging.fuyu28.workers.dev/api/v1> |
| APIドキュメント（Swagger UI） | <https://tomayaken-backend-staging.fuyu28.workers.dev/api/v1/docs> |

- 管理者APIは、運営者の Cognito のアカウントでログインして受け取ったトークンで呼ぶ。アカウントが必要な人はメンテナーに聞く。
- 構成と運用の手順は [docs/infrastructure.md](./docs/infrastructure.md#staging-環境) を参照。

## 本番環境（AWS）

本番環境は AWS CDK（`infra/`）で、AWS の無料プランで作れる範囲で組む。発表の日とテストのときだけ作り、使い終わったら消す。手順は [docs/infrastructure.md](./docs/infrastructure.md#デプロイと削除の手順) を参照。

## ローカルで起動する

API を動かして試すだけなら、Docker だけで起動できる。

```sh
cp .env.example .env
docker compose up --build
```

バックエンドのコードを変えるときは、DB だけを Docker で動かし、APIサーバーはホストの Node.js 24 で動かす。

```sh
npm install
cp .env.example .env
npm run db:up && npm run db:migrate && npm run db:seed
npm run dev
```

どちらも <http://localhost:3000> で起動し、APIドキュメントは <http://localhost:3000/api/v1/docs> で見られる。2つの方法の違いや切り替え方は [docs/development.md](./docs/development.md#起動のしかた) を参照。

## 開発の流れ

コードを変えたら、次を流してから PR を出す（PR は `dev` ブランチに向ける）。

```sh
npm run check:fix   # format・lint の自動修正（Biome）
npm run typecheck   # 型チェック
npm test            # DBを使わないテスト
npm run test:db     # DBにつなぐテスト（先に npm run db:up）
```

テストの書き方、スキーマや API を変えたときの手順は [docs/development.md](./docs/development.md) を参照。

## CI / CD

- **CI**: PR ごとに、lint・型チェック・テスト・マイグレーションの確認を GitHub Actions で行う（[詳細](./docs/development.md#ci)）。
- **CD**: `dev` に push される（PR がマージされる）と、staging の DB にマイグレーションを流し、staging にデプロイする（[詳細](./docs/infrastructure.md#デプロイと運用)）。

## 初期データ（seed）

IDは固定値なので、DBを作り直しても変わらない。staging にも同じデータが入っている。

| 避難所 | ID | 収容人数 | 緯度, 経度 |
| --- | --- | --- | --- |
| 第一小学校 | `01a19fe0-339a-77ad-8adf-2fd52c8110fa` | 500 | 35.6812, 139.7671 |
| 中央公民館 | `01a19fe0-339d-7651-b398-8ae97d2d07cb` | 120 | 35.6852, 139.7528 |
| 市民体育館 | `01a19fe0-339d-7651-b398-8d2c5c80f87c` | 800 | 35.6905, 139.7004 |

- 物資: 水 / 毛布 / 非常食 / 簡易トイレ
- 災害: 「デモ用災害」を active で1件作成する（active な災害がない場合のみ）。初回は固定ID `01a19fe0-339d-7651-b398-a1815a9a5e03`、その災害が終了済みなら新しいIDで作る
