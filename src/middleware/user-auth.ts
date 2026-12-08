import { createMiddleware } from "hono/factory";
import { AppError } from "../errors/app-error.js";
import { bearerToken } from "../lib/bearer-token.js";
import * as userService from "../services/user-service.js";
import type { AppEnv } from "../types.js";

/**
 * 利用者の認証（docs/architecture.md「認証方針」）。
 * 登録（PUT /users/:userId）のときに受け取った端末トークンを `Authorization: Bearer <token>` で送る。
 * トークンの持ち主を `c.var.userId` と `c.var.user` に設定する。
 * トークンがない、または該当する利用者がいなければ 401。
 *
 * 将来はマイナンバーカードによる本人確認などに差し替える。
 */
export const userAuth = createMiddleware<AppEnv>(async (c, next) => {
  const token = bearerToken(c.req.header("Authorization"));
  if (!token) {
    throw new AppError(
      "UNAUTHORIZED",
      "Authorization header with the device token is missing or invalid.",
    );
  }
  const user = await userService.findAppUserByDeviceToken(token);
  if (!user) {
    throw new AppError(
      "UNAUTHORIZED",
      "The device token is not valid. Register with PUT /users/{userId} first.",
    );
  }
  c.set("userId", user.id);
  c.set("user", user);
  await next();
});
