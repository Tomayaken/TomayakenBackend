import { App, Tags } from "aws-cdk-lib";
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

const stack = new TomayakenStack(app, "TomayakenBackend", {
  description: "避難所DX バックエンドのデモ環境",
  // アカウントとリージョンは、AWS CLI のプロファイル（AWS_PROFILE / AWS_REGION）から決まる
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
  extraCorsOrigins,
  apiConcurrency,
});
Tags.of(stack).add("project", "tomayaken");
