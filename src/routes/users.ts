import { createRoute } from "@hono/zod-openapi";
import { notImplemented } from "../errors/app-error.js";
import { errorResponses, jsonBody, jsonContent } from "../schemas/common.js";
import { UserIdParam } from "../schemas/params.js";
import {
  EMPTY_ATTRIBUTES,
  hasAttributes,
  PutUserRequest,
  User,
} from "../schemas/user.js";
import * as userService from "../services/user-service.js";
import { createRouter } from "./router.js";

const putUser = createRoute({
  operationId: "putUser",
  method: "put",
  path: "/users/{userId}",
  tags: ["User"],
  security: [],
  summary: "利用者登録・名前と属性の更新",
  description: [
    "アプリが初回起動時に生成したUUIDで利用者を登録する。冪等で、既存なら名前と属性を更新する。新規作成時はその利用者だけの世帯を同時に作る。X-User-Id は不要。",
    "- 属性は任意。省略した項目は変えず、null を送るとその項目を消す。",
    "- 端末を持たない家族（POST /me/household/members で追加した人）のIDは 403 FORBIDDEN。",
    "- 属性の保存は未実装（#31）。属性を送ると 501 NOT_IMPLEMENTED、レスポンスの属性は null。",
  ].join("\n"),
  request: { params: UserIdParam, body: jsonBody(PutUserRequest) },
  responses: {
    200: jsonContent(User, "登録・更新後の利用者"),
    ...errorResponses("INVALID_REQUEST", "FORBIDDEN"),
  },
});

export const userRoutes = createRouter().openapi(putUser, async (c) => {
  const { userId } = c.req.valid("param");
  const body = c.req.valid("json");
  // TODO(#31): 属性を保存する
  if (hasAttributes(body)) notImplemented();
  const user = await userService.putUser(userId, body.name);
  return c.json({ ...user, ...EMPTY_ATTRIBUTES }, 200);
});
