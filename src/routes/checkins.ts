import { createRoute } from "@hono/zod-openapi";
import { notImplemented } from "../errors/app-error.js";
import { userAuth } from "../middleware/user-auth.js";
import { Checkin, CheckinItems, CheckinRequest } from "../schemas/checkin.js";
import { errorResponses, jsonBody, jsonContent } from "../schemas/common.js";
import { CheckinIdParam, ShelterIdParam } from "../schemas/params.js";
import * as checkinService from "../services/checkin-service.js";
import { createRouter, userSecurity } from "./router.js";

const checkin = createRoute({
  operationId: "checkin",
  method: "post",
  path: "/shelters/{shelterId}/checkins",
  tags: ["CheckIn"],
  summary: "チェックイン（世帯まとめて可）",
  description: [
    "全員分を1トランザクションで処理する。",
    "- 同じ避難所に滞在中のユーザーは既存のチェックインを返す（冪等）。",
    "- 別の避難所に滞在中のユーザーが1人でもいれば、全体を取り消して ALREADY_CHECKED_IN を返す。details.conflicts に対象ユーザーと滞在先（CheckinConflict の配列）が入る。",
    "- チェックインはactiveな災害に自動で紐づく。",
    "- attributes で、事前に登録していない人の属性を同時に登録できる。属性の保存は未実装（#31）で、attributes を送ると 501 NOT_IMPLEMENTED。",
  ].join("\n"),
  security: userSecurity,
  middleware: [userAuth] as const,
  request: { params: ShelterIdParam, body: jsonBody(CheckinRequest) },
  responses: {
    201: jsonContent(CheckinItems, "チェックイン（既存分を含む）"),
    ...errorResponses(
      "INVALID_REQUEST",
      "UNAUTHORIZED",
      "FORBIDDEN",
      "SHELTER_NOT_FOUND",
      "NO_ACTIVE_DISASTER",
      "ALREADY_CHECKED_IN",
    ),
  },
});

const checkout = createRoute({
  operationId: "checkout",
  method: "post",
  path: "/checkins/{checkinId}/checkout",
  tags: ["CheckIn"],
  summary: "チェックアウト（世帯メンバー分も可）",
  security: userSecurity,
  middleware: [userAuth] as const,
  request: { params: CheckinIdParam },
  responses: {
    200: jsonContent(Checkin, "更新後のチェックイン"),
    ...errorResponses(
      "INVALID_REQUEST",
      "UNAUTHORIZED",
      "FORBIDDEN",
      "CHECKIN_NOT_FOUND",
      "NOT_CHECKED_IN",
    ),
  },
});

export const checkinRoutes = createRouter()
  .openapi(checkin, async (c) => {
    const { shelterId } = c.req.valid("param");
    const { userIds, attributes } = c.req.valid("json");
    // TODO(#31): 属性を保存する
    if (attributes) notImplemented();
    return c.json(
      await checkinService.checkIn(c.var.user, shelterId, userIds),
      201,
    );
  })
  .openapi(checkout, async (c) => {
    const { checkinId } = c.req.valid("param");
    return c.json(await checkinService.checkOut(c.var.user, checkinId), 200);
  });
