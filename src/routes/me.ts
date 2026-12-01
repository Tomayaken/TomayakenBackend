import { createRoute } from "@hono/zod-openapi";
import { notImplemented } from "../errors/app-error.js";
import { userAuth } from "../middleware/user-auth.js";
import { MyCheckinsResponse } from "../schemas/checkin.js";
import { errorResponses, jsonBody, jsonContent } from "../schemas/common.js";
import { UserIdParam } from "../schemas/params.js";
import {
  AddHouseholdMemberRequest,
  EMPTY_ATTRIBUTES,
  Household,
  hasAttributes,
  UpdateHouseholdMemberRequest,
  User,
} from "../schemas/user.js";
import * as checkinService from "../services/checkin-service.js";
import * as userService from "../services/user-service.js";
import { createRouter, userSecurity } from "./router.js";

const getHousehold = createRoute({
  operationId: "getHousehold",
  method: "get",
  path: "/me/household",
  tags: ["User"],
  summary: "自分の世帯とメンバー",
  description:
    "メンバーは登録順。属性の保存は未実装（#31）なので、属性は null を返す。",
  security: userSecurity,
  middleware: [userAuth] as const,
  responses: {
    200: jsonContent(Household, "世帯"),
    ...errorResponses("UNAUTHORIZED"),
  },
});

const addHouseholdMember = createRoute({
  operationId: "addHouseholdMember",
  method: "post",
  path: "/me/household/members",
  tags: ["User"],
  summary: "端末を持たない家族を世帯に追加",
  description: [
    "IDはサーバーが生成する。アプリを入れたときに、スマホを持たない家族の分も属性と一緒に登録しておく想定。",
    "- 属性は任意。",
    "- 属性の保存は未実装（#31）。属性を送ると 501 NOT_IMPLEMENTED、レスポンスの属性は null。",
  ].join("\n"),
  security: userSecurity,
  middleware: [userAuth] as const,
  request: { body: jsonBody(AddHouseholdMemberRequest) },
  responses: {
    201: jsonContent(User, "追加した世帯メンバー"),
    ...errorResponses("INVALID_REQUEST", "UNAUTHORIZED"),
  },
});

const updateHouseholdMember = createRoute({
  operationId: "updateHouseholdMember",
  method: "patch",
  path: "/me/household/members/{userId}",
  tags: ["User"],
  summary: "世帯メンバーの名前・属性を編集",
  description: [
    "自分を含む、同じ世帯のメンバーの名前と属性を編集する。端末を持つメンバーも編集できる。",
    "- 省略した項目は変えず、null を送るとその項目を消す（name は消せない）。",
    "- 別の世帯の利用者は 403 FORBIDDEN。",
    "- 未実装（#31）。501 NOT_IMPLEMENTED を返す。",
  ].join("\n"),
  security: userSecurity,
  middleware: [userAuth] as const,
  request: {
    params: UserIdParam,
    body: jsonBody(UpdateHouseholdMemberRequest),
  },
  responses: {
    200: jsonContent(User, "編集後の世帯メンバー"),
    ...errorResponses(
      "INVALID_REQUEST",
      "UNAUTHORIZED",
      "FORBIDDEN",
      "USER_NOT_FOUND",
    ),
  },
});

const removeHouseholdMember = createRoute({
  operationId: "removeHouseholdMember",
  method: "delete",
  path: "/me/household/members/{userId}",
  tags: ["User"],
  summary: "端末を持たない家族を世帯から外す",
  description: [
    "外せるのは、POST /me/household/members で追加した端末を持たない家族（hasDevice が false）だけ。",
    "- 端末を持つメンバーや自分、別の世帯の利用者は 403 FORBIDDEN。",
    "- 避難所に滞在中（チェックアウトしていない）なら 409 MEMBER_CHECKED_IN。先にチェックアウトする。",
    "- 過去のチェックインの記録は残す。",
    "- 未実装（#31）。501 NOT_IMPLEMENTED を返す。",
  ].join("\n"),
  security: userSecurity,
  middleware: [userAuth] as const,
  request: { params: UserIdParam },
  responses: {
    200: jsonContent(Household, "外したあとの世帯"),
    ...errorResponses(
      "INVALID_REQUEST",
      "UNAUTHORIZED",
      "FORBIDDEN",
      "USER_NOT_FOUND",
      "MEMBER_CHECKED_IN",
    ),
  },
});

const getMyCheckins = createRoute({
  operationId: "getMyCheckins",
  method: "get",
  path: "/me/checkins",
  tags: ["CheckIn"],
  summary: "世帯メンバー全員の現在のチェックイン状態",
  description: "チェックインしていないメンバーは checkin: null。",
  security: userSecurity,
  middleware: [userAuth] as const,
  responses: {
    200: jsonContent(MyCheckinsResponse, "世帯メンバーごとの滞在状態"),
    ...errorResponses("UNAUTHORIZED"),
  },
});

export const meRoutes = createRouter()
  .openapi(getHousehold, async (c) => {
    const household = await userService.getHousehold(c.var.user);
    // TODO(#31): 保存した属性を返す
    return c.json(
      {
        ...household,
        members: household.members.map((member) => ({
          ...member,
          ...EMPTY_ATTRIBUTES,
        })),
      },
      200,
    );
  })
  .openapi(addHouseholdMember, async (c) => {
    const body = c.req.valid("json");
    // TODO(#31): 属性を保存する
    if (hasAttributes(body)) notImplemented();
    const member = await userService.addHouseholdMember(c.var.user, body.name);
    return c.json({ ...member, ...EMPTY_ATTRIBUTES }, 201);
  })
  .openapi(updateHouseholdMember, () => notImplemented())
  .openapi(removeHouseholdMember, () => notImplemented())
  .openapi(getMyCheckins, async (c) => {
    return c.json(await checkinService.getMyCheckins(c.var.user), 200);
  });
