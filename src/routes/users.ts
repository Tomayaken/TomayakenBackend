import { createRoute } from "@hono/zod-openapi";
import { bearerToken } from "../lib/bearer-token.js";
import { errorResponses, jsonBody, jsonContent } from "../schemas/common.js";
import { UserIdParam } from "../schemas/params.js";
import { PutUserRequest, RegisteredUser, User } from "../schemas/user.js";
import * as userService from "../services/user-service.js";
import { createRouter, userSecurity } from "./router.js";

const putUser = createRoute({
  operationId: "putUser",
  method: "put",
  path: "/users/{userId}",
  tags: ["User"],
  // 新規登録はトークンなし、更新は端末トークンが要る
  security: [{}, ...userSecurity],
  summary: "利用者登録・名前と属性の更新",
  description: [
    "アプリが初回起動時に生成したUUIDで利用者を登録する。新規作成時はその利用者だけの世帯を同時に作り、201 で端末トークン（deviceToken）を返す。",
    "- 端末トークンを返すのは、この登録のときだけ。以後の利用者APIは `Authorization: Bearer <deviceToken>` で呼ぶ。",
    "- 登録済みのIDなら、そのIDの端末トークンを付けたときだけ名前と属性を更新して 200 を返す。付けていない・違うときは 401 UNAUTHORIZED。",
    "- 登録のレスポンスを受け取れなかったなど、端末トークンを持たずに 401 になったら、新しいUUIDで登録し直す。",
    "- 属性は任意。省略した項目は変えず、null を送るとその項目を消す。",
    "- 端末を持たない家族（POST /me/household/members で追加した人）のIDは 403 FORBIDDEN。",
    "- このAPIでは careNeeds と careNeedsOther は null を返す。保存値は世帯APIで取得する。",
  ].join("\n"),
  request: { params: UserIdParam, body: jsonBody(PutUserRequest) },
  responses: {
    200: jsonContent(User, "更新後の利用者"),
    201: jsonContent(RegisteredUser, "登録した利用者と端末トークン"),
    ...errorResponses("INVALID_REQUEST", "UNAUTHORIZED", "FORBIDDEN"),
  },
});

export const userRoutes = createRouter().openapi(putUser, async (c) => {
  const { userId } = c.req.valid("param");
  const { name, ...attributes } = c.req.valid("json");
  const { user, deviceToken } = await userService.putUser(
    userId,
    name,
    attributes,
    bearerToken(c.req.header("Authorization")),
  );
  const body = { ...user, careNeeds: null, careNeedsOther: null };
  return deviceToken
    ? c.json({ ...body, deviceToken }, 201)
    : c.json(body, 200);
});
