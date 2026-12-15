import { Hono } from "hono";
import { handle } from "hono/aws-lambda";
import { app } from "./app.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import type { AppEnv } from "./types.js";

/** hono/aws-lambda が c.env に入れる、Lambda のイベント（HTTP API の payload v2） */
type LambdaBindings = {
  event?: {
    requestContext?: {
      authorizer?: { jwt?: { claims?: Record<string, unknown> } };
    };
  };
};

/**
 * Lambda 用のアプリ。API Gateway の JWT オーソライザーが検証したクレームを
 * Lambda のイベントから取り出し、`c.var.verifiedAdminClaims` に入れてからアプリに渡す。
 * Lambda のイベントの形を知っているのはここだけにする（admin-auth はこれを読む）。
 */
export const lambdaApp = new Hono<AppEnv>();
lambdaApp.use(async (c, next) => {
  const claims = (c.env as LambdaBindings | undefined)?.event?.requestContext
    ?.authorizer?.jwt?.claims;
  if (claims) c.set("verifiedAdminClaims", claims);
  await next();
});
lambdaApp.route("/", app);
lambdaApp.onError(errorHandler);
lambdaApp.notFound(notFoundHandler);

export const handler = handle(lambdaApp);
