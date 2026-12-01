# 実行環境

アプリケーションコードは共通とし、実行環境ごとのエントリポイントだけを切り替える（[architecture.md](./architecture.md#4-基本方針)）。

## 環境比較

| | Development | Staging | Production |
| --- | --- | --- | --- |
| 管理画面 | Vite dev server | （ローカルの Vite から staging API へ接続） | S3 + CloudFront |
| 利用者アプリ | 実機 / エミュレーターからローカルAPIへ接続 | staging API へ接続 | 本番APIへ接続 |
| API実行環境 | Hono Node.js Server (:3000) | Cloudflare Workers | API Gateway → Lambda |
| DB | PostgreSQL on Docker (:5432) | Neon（Hyperdrive 経由） | Amazon RDS for PostgreSQL |
| デプロイ | — | `dev` への push で GitHub Actions | AWS CDK |

## ローカル開発

ローカルではAWSサービスを使用しない。

```text
Browser (管理画面) ──→ Vite ──┐
                              ├──→ Hono :3000 ──→ Docker PostgreSQL :5432
Flutterアプリ (実機) ─────────┘
```

- API Gateway / Lambda / RDS / CloudFront / S3 はローカル再現しない。エミュレーターも使用しない。
- PostgreSQLは `compose.yaml` で起動する。`docker compose up` で、PostgreSQL・マイグレーションと seed・APIサーバーをまとめて起動することもできる（[development.md](./development.md#docker-だけで起動する)）。
- 初期データは `src/db/seed.ts` で投入する（避難所・物資・activeな災害）。
- 実機のFlutterアプリから接続する場合は、同一LAN上の開発PCのIPを指定する。

## テスト

- Vitest を使用する。
- Serviceのテストは Docker の PostgreSQL に実接続して行う（DBはモックしない）。開発用DBとは別のテスト用DB（`tomayaken_test`）を使い、テストごとに全テーブルを空にする。
- Routeは Hono の `app.request()` で主要な正常系・異常系を確認する。
- 実行方法とテストの書き方は [development.md](./development.md#テストの書き方) を参照。

## staging 環境

`dev` ブランチの最新を常に動かしておく環境。管理画面やアプリの開発者が、バックエンドをローカルで起動せずに使える。本番の AWS は使わない間は削除する運用のため、常時動かす staging は Cloudflare Workers と Neon の無料枠で動かす。

```text
Client ──→ Cloudflare Workers (src/worker.ts) ──→ Hyperdrive ──→ Neon PostgreSQL
```

- エントリポイントは `src/worker.ts`、設定は `wrangler.jsonc`。
- Workers ではリクエストをまたいで接続を使い回せない。そのため、リクエストごとに接続プール（サイズ1）を作り、レスポンスを返したあとで閉じる。接続の使い回しは Hyperdrive が受け持つ。Service は `getDb()` のままで、`runWithDb()`（`src/db/client.ts`）がリクエストごとのDBを渡す。
- `dev` に push されると、GitHub Actions（`.github/workflows/deploy-staging.yml`）がマイグレーションを流してからデプロイする。seed は自動では流さない。
- `npm run worker:dev` で、Workers のランタイム（workerd）を使ってローカルで動かせる。DB はローカルの Docker の PostgreSQL を使う。

### 初回のセットアップ

1. [Neon](https://neon.tech/) でプロジェクトを作る（リージョンは AWS Asia Pacific 1 (Singapore)）。接続文字列は、pooler ではない直接接続のもの（ホスト名に `-pooler` が付かないもの）を使う。
2. Wrangler で Cloudflare にログインし、Hyperdrive を作る。staging では書き込んだ直後に一覧を読むことが多いので、キャッシュは切る。

   ```sh
   npx wrangler login
   npx wrangler hyperdrive create tomayaken-staging \
     --connection-string="<Neon の接続文字列>" --caching-disabled
   ```

3. 出力された ID を `wrangler.jsonc` の `hyperdrive[0].id` に書いてコミットする（ID は秘密情報ではない）。
4. 管理者APIのトークンを設定する。

   ```sh
   npx wrangler secret put ADMIN_TOKEN
   ```

5. 手元からマイグレーションと seed を流す。

   ```sh
   DATABASE_URL="<Neon の接続文字列>" npm run db:migrate
   DATABASE_URL="<Neon の接続文字列>" npm run db:seed
   ```

6. GitHub のリポジトリに Environment `staging` を作り、次の Secrets を登録する。

   | Secret | 内容 |
   | --- | --- |
   | `CLOUDFLARE_API_TOKEN` | Cloudflare の API トークン（テンプレート「Edit Cloudflare Workers」で作る） |
   | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare のアカウント ID |
   | `STAGING_DATABASE_URL` | Neon の接続文字列（マイグレーションに使う） |

デプロイ先の URL は <https://tomayaken-backend-staging.fuyu28.workers.dev>。APIドキュメントは [/api/v1/docs](https://tomayaken-backend-staging.fuyu28.workers.dev/api/v1/docs) で見られる。

### デプロイと運用

```text
dev に push（PR のマージ）
  → Neon にマイグレーションを流す（npm run db:migrate）
  → Cloudflare Workers にデプロイする（npm run deploy:staging）
```

- **いつ動くか**: `dev` への push のたび。ただし、Markdown・`docs/`・`explainers/` だけの変更では動かない。Actions の画面から手動で動かすこともできる（`workflow_dispatch`）。
- **同時に動いたとき**: デプロイは1つずつ順に行う。前のデプロイを途中で止めることはしない。
- **使う Secrets**: GitHub の Environment `staging` に登録している（[初回のセットアップ](#初回のセットアップ) の 6）。
- **失敗したとき**: マイグレーションで失敗した場合、デプロイは行われず、前のバージョンが動き続ける。ログは Actions の「Deploy staging」で見られる。
- **前のバージョンに戻すとき**: `npx wrangler rollback` で、Workers を1つ前のバージョンに戻せる。ただし、DB のマイグレーションは戻らない。
- **手元からデプロイするとき**: `npx wrangler login` のあとに `npm run deploy:staging` を実行する。マイグレーションは流れないので、スキーマを変えたときは先に流す。
- **seed**: 自動では流さない。staging の DB を作り直したときは、手元から `DATABASE_URL="<Neon の接続文字列>" npm run db:seed` を流す。
- **ネットワーク**: 大学など、外向きの 5432 番を止めているネットワークからは Neon につながらない。手元からマイグレーションや seed を流すときは、別のネットワーク（テザリングなど）を使う。

## 本番環境

```text
                    Internet
                        |
             +----------+----------+
             |                     |
             v                     v
        CloudFront             API Gateway
             |                     |
             v                     v
       S3 (管理画面)             Lambda (VPC内)
                                   |
                                   v
                                  RDS
```

| 対象 | デプロイの流れ |
| --- | --- |
| 管理画面 | React + Vite → `npm run build` → S3 → CloudFront |
| Backend | Hono → Lambda（`src/lambda.ts`）→ API Gateway |
| Database | RDS PostgreSQL（マイグレーション・seedはVPC内の専用Lambdaから実行） |
| IaC | AWS CDK（`infra/`）。詳細は [IaC（AWS CDK）](#iacaws-cdk) |

## IaC（AWS CDK）

### 採用理由

- **使わない間は環境を削除して料金を抑えられる**。常時課金されるのは実質RDSのみのため、`cdk destroy` で削除し、デモ前に `cdk deploy` で再作成する運用ができる。
- VPC / Security Group / Lambdaの VPC 配置など、手作業で間違えやすいネットワーク設定をコードで固定できる。
- バックエンドと同じTypeScriptで、同じリポジトリに置ける。`NodejsFunction` によりLambdaのビルドとアップロードも `cdk deploy` に含められる。

### 対象範囲

1スタック・最小構成とする。

| リソース | 構成 |
| --- | --- |
| VPC | Private Isolated サブネットのみ（NAT Gatewayなし） |
| RDS | PostgreSQL / `db.t4g.micro` / Single-AZ |
| Security Group | Lambda → RDS の TCP/5432 のみ許可 |
| Lambda（API） | `NodejsFunction`（`src/lambda.ts`）、VPC内に配置 |
| Lambda（DB操作） | `NodejsFunction`（`src/migrate.ts`）。マイグレーションとseedを実行する。API Gatewayには公開しない |
| API Gateway | HTTP API |
| S3 + CloudFront | 管理画面の配信 |

Secrets Manager / RDS Proxy / Cognito は対象外とし、[発展構想](./architecture.md#10-発展構想) で扱う。

### 運用

```text
デモ前:  cdk deploy → aws lambda invoke（DB操作Lambda: migrate + seed）
デモ後:  cdk destroy（RDSのデータは破棄してよい前提）
```

- 初回のみ `cdk bootstrap` が必要。
- RDSは外部公開せず、NAT Gatewayもないため、開発PCから drizzle-kit で直接マイグレーションはできない。DB操作Lambdaは drizzle の `migrate()` で `src/db/migrations/` を適用する。
- NAT Gatewayがないため、Lambdaからインターネット（外部API）へは出られない。外部連携が必要になったら VPC Endpoint か NAT を追加する。
- RDSを含むため、初回のデプロイは10〜20分程度かかる。

## DB接続

- デモ規模のため、Lambdaからは接続プールサイズ1で直接接続する。
- 同時実行数が増えて接続数が問題になる場合、余裕があれば RDS Proxy を導入する。

## RDSネットワーク

RDSはインターネットへ直接公開しない。

```text
Lambda
   |
Security Group
   |
   | TCP/5432
   v
RDS
```

- RDSのSecurity Groupでは、LambdaからのPostgreSQL接続のみ許可する。
- 開発者PCからRDSへ直接接続することは基本的に想定しない。

## 環境変数

環境ごとの差異は環境変数で管理する。アプリケーションコードに環境判定による分岐を大量に作らない。

| 変数 | 説明 | 開発 | 本番 |
| --- | --- | --- | --- |
| `DATABASE_URL` | DB接続文字列 | DockerのPostgreSQL | RDS接続文字列 |
| `NODE_ENV` | 実行モード | `development` | `production` |
| `CORS_ORIGIN` | 許可する管理画面のOrigin | Viteの開発サーバー | CloudFrontのドメイン |
| `ADMIN_TOKEN` | 管理者APIのBearerトークン | 任意の固定値 | ランダムな長い値 |
| `PORT` | ローカルサーバーのポート | `3000` | （不要） |
| `TEST_DATABASE_URL` | DBを使うテストの接続先（DB名は `_test` で終わること） | 省略時は `tomayaken_test` | （不要） |

- デモでは本番の秘密情報もLambdaの環境変数で渡す。発展として Secrets Manager に移す。
- Flutterアプリはブラウザではないため、CORSの対象外。
