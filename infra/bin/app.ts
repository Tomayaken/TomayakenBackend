import { App, Tags } from "aws-cdk-lib";
import { TomayakenAuthStack } from "../lib/auth-stack.js";
import { TomayakenStack } from "../lib/stack.js";

const app = new App();

// ローカルの Vite など、管理画面以外から本番の API を呼ぶときに足す。
// 例: npx cdk deploy -c extraCorsOrigins=http://localhost:5173
const extraCorsOrigins = (
  app.node.tryGetContext("extraCorsOrigins") as string | undefined
)
  ?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// API の Lambda の同時実行数の上限（予約）。Lambda の同時実行数の上限を引き上げたときに使う。
// 例: npx cdk deploy -c apiConcurrency=20
const apiConcurrencyContext = app.node.tryGetContext("apiConcurrency") as
  | string
  | undefined;
const apiConcurrency = apiConcurrencyContext
  ? Number(apiConcurrencyContext)
  : undefined;

// アカウントとリージョンは、AWS CLI のプロファイル（AWS_PROFILE / AWS_REGION）から決まる
const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION,
};

// 運営者のユーザープール。本番のスタックを消しても残しておく（lib/auth-stack.ts）
const auth = new TomayakenAuthStack(app, "TomayakenAuth", {
  description: "避難所DX 運営者のログイン（Cognito）",
  env,
});

const stack = new TomayakenStack(app, "TomayakenBackend", {
  description: "避難所DX バックエンドのデモ環境",
  env,
  extraCorsOrigins,
  apiConcurrency,
  userPool: auth.userPool,
  userPoolClient: auth.userPoolClient,
});

for (const s of [auth, stack]) Tags.of(s).add("project", "tomayaken");
