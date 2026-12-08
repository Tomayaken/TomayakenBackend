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
                     RDS for PostgreSQL
```

| 対象 | デプロイの流れ |
| --- | --- |
| 管理画面 | React + Vite → `npm run build` → S3 → CloudFront |
| Backend | Hono → Lambda（`src/lambda.ts`）→ API Gateway |
| Database | RDS for PostgreSQL。マイグレーション・seedはVPC内の専用Lambdaから実行 |
| IaC | AWS CDK（`infra/`）。詳細は [IaC（AWS CDK）](#iacaws-cdk) |

## IaC（AWS CDK）

### 採用理由

- **必要なときだけ作って、使い終わったら消せる**。本番環境を動かすのは発表の日と数回のテストだけなので、`cdk deploy` で作り、`cdk destroy` で消す。毎回同じ構成で作り直せる。
- VPC / Security Group / Lambdaの VPC 配置など、手作業で間違えやすいネットワーク設定をコードで固定できる。
- バックエンドと同じTypeScriptで、同じリポジトリに置ける。`NodejsFunction` によりLambdaのビルドとアップロードも `cdk deploy` に含められる。

### 対象範囲

1スタックとし、AWS の無料プラン（Free plan）で作れる範囲で組む。

| リソース | 構成 |
| --- | --- |
| VPC | Private Isolated サブネットのみ（NAT Gatewayなし） |
| RDS | RDS for PostgreSQL 17 / `db.t4g.micro` / Single-AZ / ストレージ 20GB。IAM 認証を有効にする |
| Security Group | Lambda → RDS の TCP/5432 のみ許可 |
| Lambda（API） | `NodejsFunction`（`src/lambda.ts`）、VPC内に配置。IAM 認証で DB に入る |
| Lambda（DB操作） | `NodejsFunction`（`src/migrate.ts`）。マイグレーションとseedを実行し、API 用の DB ユーザーを用意する。API Gatewayには公開しない |
| API Gateway | HTTP API。スロットリングは毎秒 50 件（瞬間的には 100 件まで） |
| S3 + CloudFront | 管理画面の配信 |

無料プランで使えないもの・使わないもの:

- **Aurora**: 無料プランでは、エクスプレス設定（VPC の外に置き、IAM 認証だけで接続する作り方）でしか作れない。
- **RDS Proxy**: 無料プランの対象外。接続数は、Lambda の同時実行数の上限で抑える（[DB接続](#db接続)）。
- **Multi-AZ・自動バックアップ**: 無料プランでは使えない、または制限がある。使い終わったら消す前提なので、なくてよい。
- **Cognito・WAF**: 対象外とし、[発展構想](./architecture.md#10-発展構想) で扱う。

無料プランのアカウントは、作ってから 6 か月たつか、クレジットを使い切ると閉じられる。発表の日に動かせればよいので、問題にならない。

### 運用

```text
発表・テストの前:  cdk deploy → aws lambda invoke（DB操作Lambda: migrate + seed + DBユーザー）
コードの変更:     cdk deploy（スキーマを変えたら DB操作Lambda も実行する）
使い終わったら:   cdk destroy（DBのデータは破棄してよい前提）
```

- 初回のみ `cdk bootstrap` が必要。
- RDS は外部公開せず、NAT Gatewayもないため、開発PCから drizzle-kit で直接マイグレーションはできない。DB操作Lambdaは drizzle の `migrate()` で `src/db/migrations/` を適用する。CDK がバンドルの隣（`db/migrations/`）に SQL をコピーする。
- NAT Gatewayがないため、Lambdaからインターネット（外部API）へは出られない。外部連携が必要になったら VPC Endpoint か NAT を追加する。
- RDS を作るため、デプロイには10分前後かかる。発表の当日は余裕を持って作っておく。2回目以降の `cdk deploy`（Lambda のコードの更新など）は数分で終わる。
- 作り直すたびに、API と管理画面の URL、`ADMIN_TOKEN` が変わる。利用者アプリと管理画面の接続先も合わせて変える。

### デプロイと削除の手順

CDK のコードは `infra/`（スタックは `infra/lib/stack.ts`）にある。アプリ本体とは別のパッケージにしている。

**準備（初回のみ）**

1. AWS CLI を入れ、デプロイ先のアカウントの認証情報を設定する（`aws configure` や `aws sso login`）。`AWS_PROFILE` と `AWS_REGION` で、デプロイ先のアカウントとリージョンが決まる。
2. 依存を入れる。Lambda のバンドルにはアプリ本体の依存も使うので、ルートと `infra/` の両方で実行する。

   ```sh
   npm ci
   cd infra && npm ci
   ```

3. アカウントとリージョンごとに一度だけ、CDK の準備をする。

   ```sh
   npx cdk bootstrap
   ```

**デプロイ（最初の1回と、コードを変えたとき）**

`infra/` で実行する。

```sh
npx cdk deploy
```

終わると、次の値が出力される。

| 出力 | 内容 |
| --- | --- |
| `ApiUrl` | API のベース URL（`https://…/api/v1`）。利用者アプリと管理画面の接続先 |
| `MigrateFunctionName` | マイグレーションと seed を流す Lambda |
| `AdminTokenSecretArn` | `ADMIN_TOKEN` を入れた Secret |
| `AdminWebUrl` | 管理画面の URL（CloudFront） |
| `AdminWebBucketName` / `AdminWebDistributionId` | 管理画面のビルド結果を置く S3 バケットと、CloudFront の ID |

続けて、マイグレーションと seed を流す。seed は何度流しても同じ状態になる。seed を飛ばすときは `--payload '{"seed": false}'` にする。

```sh
aws lambda invoke --function-name <MigrateFunctionName> \
  --cli-binary-format raw-in-base64-out --payload '{}' /dev/stdout
```

DB操作Lambdaは、マイグレーションのあと API の Lambda が使う DB ユーザー（`tomayaken_app`）を用意する。この Lambda を流すまで、API は DB に入れない。

動作を確かめる。

```sh
curl <ApiUrl>/shelters
```

主な API を一通り呼んで確かめるときは、スモークテストを流す（ルートで実行）。物資の在庫は元に戻し、active な災害は終了しない。作った利用者（名前が「スモークテスト」で始まる）は DB に残る。まだ実装していないエンドポイント（501）は飛ばす。

```sh
API_URL=<ApiUrl> ADMIN_TOKEN=<ADMIN_TOKEN> npm run smoke
```
管理画面から管理者 API を呼ぶためのトークンは、次で取り出す。

```sh
aws secretsmanager get-secret-value --secret-id <AdminTokenSecretArn> \
  --query SecretString --output text
```

管理画面のビルド結果（`dist/`）は、S3 に置いてから CloudFront のキャッシュを消す。

```sh
aws s3 sync dist/ s3://<AdminWebBucketName>/ --delete
aws cloudfront create-invalidation --distribution-id <AdminWebDistributionId> --paths '/*'
```

ローカルの Vite から本番の API を呼ぶときは、CORS で許可する Origin を足してデプロイする。

```sh
npx cdk deploy -c extraCorsOrigins=http://localhost:5173
```

**削除（使い終わったら）**

RDS は動かしている間ずっとクレジットを使うので、発表やテストが終わったら消す。

```sh
npx cdk destroy
```

DB のデータ、S3 の管理画面、Secret はすべて消える（デモ環境なので残さない）。次にデプロイすると、DB は空から作り直され、API と管理画面の URL、`ADMIN_TOKEN` も新しい値になる。

**変更を確かめる（デプロイしない）**

```sh
npx cdk synth --quiet   # テンプレートの生成と Lambda のバンドル。CI でも実行する
npx cdk diff            # デプロイ済みの環境との差分（AWS の認証情報が必要）
```

## DB接続

```text
API の Lambda ──IAM 認証──→ RDS（tomayaken_app: 表の読み書きだけ）
DB操作 Lambda ──パスワード──→ RDS（tomayaken: マスター。マイグレーションと DB ユーザーの用意）
```

- **接続数**: Lambdaからは接続プールサイズ1で直接接続するので、DB への接続数は Lambda の同時実行数と同じになる。RDS Proxy は無料プランの対象外なので使わず、同時実行数の上限で接続数を抑える。
  - 新しいアカウントは、Lambda の同時実行数の上限がアカウント全体で 10 しかない。そのままでも DB への接続は最大 10 本で、`db.t4g.micro` の上限（100 本前後）に収まる。
  - この状態では、関数ごとに上限を予約できない（予約しない分を 10 残す決まりがある）。Service Quotas で上限を引き上げたら、`npx cdk deploy -c apiConcurrency=20` で API の Lambda に上限を付ける。
- **API の Lambda は IAM 認証で入る**（`src/db/client.ts`、`DB_IAM_AUTH=true`）。パスワードの代わりに、Lambda の IAM ロールで署名した 15 分有効のトークンを使う。トークンは Lambda の中で署名して作るだけで AWS への通信はないので、外に出られない VPC のままで使える。API の Lambda には DB のパスワードを渡さない。
- **API 用の DB ユーザー**（`tomayaken_app`）は、パスワードを持たず、IAM 認証（`rds_iam`）でしか入れない。権限は表の読み書き（SELECT / INSERT / UPDATE / DELETE）だけで、表を作ったり消したりはできない。DB操作Lambdaが、マイグレーションのたびに作成と権限の付与をやり直す（`src/migrate.ts`）。
- **DB操作Lambdaはマスターのパスワードで入る**。API 用のユーザーを作るにはマスターの権限が要り、マスターを IAM 認証にするにも、最初の1回はパスワードで入る必要があるため。この Lambda は API Gateway に公開せず、手で呼ぶだけ。

## DBネットワーク

RDS はインターネットへ直接公開しない。

```text
Lambda
   |
Security Group
   |
   | TCP/5432
   v
RDS
```

- RDS の Security Group では、LambdaからのPostgreSQL接続のみ許可する。
- 開発者PCから RDS へ直接接続することは基本的に想定しない。

## 環境変数

環境ごとの差異は環境変数で管理する。アプリケーションコードに環境判定による分岐を大量に作らない。

| 変数 | 説明 | 開発 | 本番 |
| --- | --- | --- | --- |
| `DATABASE_URL` | DB接続文字列 | DockerのPostgreSQL | RDS の接続文字列（DB操作Lambdaだけ） |
| `DB_IAM_AUTH` | `true` なら IAM 認証で接続する | （不要） | `true`（API の Lambda だけ） |
| `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` | IAM 認証の接続先とユーザー | （不要） | RDS のエンドポイントと `tomayaken_app`（API の Lambda だけ） |
| `DB_APP_USER` | DB操作Lambdaが用意する API 用の DB ユーザー | （不要） | `tomayaken_app`（DB操作Lambdaだけ） |
| `DB_POOL_MAX` | 接続プールのサイズ | 省略時は 10 | `1` |
| `NODE_ENV` | 実行モード | `development` | `production` |
| `CORS_ORIGIN` | 許可する管理画面のOrigin | Viteの開発サーバー | CloudFrontのドメイン |
| `ADMIN_TOKEN` | 管理者APIのBearerトークン | 任意の固定値 | ランダムな長い値 |
| `PORT` | ローカルサーバーのポート | `3000` | （不要） |
| `TEST_DATABASE_URL` | DBを使うテストの接続先（DB名は `_test` で終わること） | 省略時は `tomayaken_test` | （不要） |

- デモでは本番の秘密情報もLambdaの環境変数で渡す。発展として、実行時に Secrets Manager から読むようにする。
- 本番の `DATABASE_URL`（DB操作Lambda）と `ADMIN_TOKEN`（API の Lambda）は、CDK が生成した Secret（DB のマスターのパスワード、管理者トークン）から、デプロイ時に CloudFormation の動的参照で Lambda の環境変数へ埋め込む。Lambda は VPC の外（Secrets Manager）へ出られないため、実行時には読みに行かない。値はテンプレートには残らないが、Lambda のコンソールでは見える。
- DB のパスワードは英数字だけにしている（URL に埋め込むため）。
- `DATABASE_URL` に `sslmode=no-verify` を付け、SSL で接続する。通信は暗号化するが、VPC 内の通信なのでサーバー証明書の検証は省く。
- 本番の `CORS_ORIGIN` は CloudFront のドメイン。`-c extraCorsOrigins=…` で Origin を足せる。
- Flutterアプリはブラウザではないため、CORSの対象外。
