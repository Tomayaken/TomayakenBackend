import { createRoute } from "@hono/zod-openapi";
import { userAuth } from "../middleware/user-auth.js";
import { MyCheckinsResponse } from "../schemas/checkin.js";
import { errorResponses, jsonBody, jsonContent } from "../schemas/common.js";
import {
  PostLocationsRequest,
  PostLocationsResponse,
} from "../schemas/forecast.js";
import { UserIdParam } from "../schemas/params.js";
import {
  AddHouseholdMemberRequest,
  Household,
  UpdateHouseholdMemberRequest,
  User,
} from "../schemas/user.js";
import * as checkinService from "../services/checkin-service.js";
import * as forecastService from "../services/forecast-service.js";
import * as userService from "../services/user-service.js";
import { createRouter, userSecurity } from "./router.js";

const getHousehold = createRoute({
  operationId: "getHousehold",
  method: "get",
  path: "/me/household",
  tags: ["User"],
  summary: "自分の世帯とメンバー",
  description: "メンバーは登録順。",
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

const postLocations = createRoute({
  operationId: "postLocations",
  method: "post",
  path: "/me/locations",
  tags: ["Forecast"],
  summary: "到着予測に使う位置情報を送信",
  description: [
    "通信が途切れたときの再送に対応できるよう、複数の点（1〜100件）をまとめて受け取る。",
    "- activeな災害がない、または本人が滞在中なら、点を保存せず `{ tracking: false, acceptedCount: 0 }` を返す。アプリはこれを受け取ったら定期送信を止める。",
    "- accuracy が 100 を超えるか負、isMocked: true、recordedAt がサーバーの時刻より5分を超えて未来または60分より前の点は捨て、保存した件数を acceptedCount に返す。",
    "- speed・heading の負の値（iOS で取れなかったときの -1）は null として扱う。",
    "- declaredShelterId は保存する点に紐づけ、最新の有効な点に値があれば向きによる推定より優先する。",
    "- 受信時に、その利用者の60分より古い位置履歴を削除する。",
  ].join("\n"),
  security: userSecurity,
  middleware: [userAuth] as const,
  request: { body: jsonBody(PostLocationsRequest) },
  responses: {
    200: jsonContent(PostLocationsResponse, "受け付けた結果"),
    ...errorResponses("INVALID_REQUEST", "UNAUTHORIZED", "SHELTER_NOT_FOUND"),
  },
});

export const meRoutes = createRouter()
  .openapi(getHousehold, async (c) => {
    return c.json(await userService.getHousehold(c.var.user), 200);
  })
  .openapi(addHouseholdMember, async (c) => {
    const { name, ...attributes } = c.req.valid("json");
    return c.json(
      await userService.addHouseholdMember(c.var.user, name, attributes),
      201,
    );
  })
  .openapi(updateHouseholdMember, async (c) => {
    const { userId } = c.req.valid("param");
    return c.json(
      await userService.updateHouseholdMember(
        c.var.user,
        userId,
        c.req.valid("json"),
      ),
      200,
    );
  })
  .openapi(removeHouseholdMember, async (c) => {
    const { userId } = c.req.valid("param");
    return c.json(
      await userService.removeHouseholdMember(c.var.user, userId),
      200,
    );
  })
  .openapi(getMyCheckins, async (c) => {
    return c.json(await checkinService.getMyCheckins(c.var.user), 200);
  })
  .openapi(postLocations, async (c) => {
    return c.json(
      await forecastService.recordLocations(c.var.user, c.req.valid("json")),
      200,
    );
  });
