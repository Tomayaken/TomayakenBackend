import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "./types.js";

export const OPENAPI_PATH = "/api/v1/openapi.json";
export const DOCS_PATH = "/api/v1/docs";

export const openApiConfig = {
  openapi: "3.0.3",
  info: {
    title: "避難所DX API",
    version: "0.1.0",
    description: [
      "避難所DX バックエンドのAPI仕様。設計の背景は docs/api.md を参照。",
      "",
      "- 利用者API: 登録（PUT /users/{userId}）のときに受け取った端末トークンを `Authorization: Bearer <deviceToken>` で付ける。",
      "- 管理者API（/api/v1/admin/*）: 運営者が Cognito でログインして受け取ったアクセストークン（JWT）を `Authorization: Bearer <token>` で付ける。ID トークンは使えない。",
      "- エラーは `{ error: { code, message, details? } }`。画面の文言は code から決める。",
      "- まだ実装していないエンドポイントは 501 NOT_IMPLEMENTED を返す。",
    ].join("\n"),
  },
  servers: [{ url: "http://localhost:3000", description: "ローカル" }],
};

export function registerSecuritySchemes(app: OpenAPIHono<AppEnv>) {
  app.openAPIRegistry.registerComponent("securitySchemes", "UserToken", {
    type: "http",
    scheme: "bearer",
    description:
      "利用者の端末トークン。PUT /users/{userId} で登録したときに1回だけ返す",
  });
  app.openAPIRegistry.registerComponent("securitySchemes", "AdminToken", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
    description:
      "運営者の Cognito のアクセストークン（JWT）。ローカル開発では npm run admin:token で作る",
  });
}
