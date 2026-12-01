import { createRoute } from "@hono/zod-openapi";
import { notImplemented } from "../../errors/app-error.js";
import {
  AdminCheckinItems,
  AdminCheckinQuery,
  Checkin,
  ProxyCheckinRequest,
  ProxyCheckinResponse,
  ShelterOccupantSummary,
} from "../../schemas/checkin.js";
import { errorResponses, jsonBody, jsonContent } from "../../schemas/common.js";
import { CheckinIdParam, ShelterIdParam } from "../../schemas/params.js";
import { EMPTY_ATTRIBUTES } from "../../schemas/user.js";
import * as checkinService from "../../services/checkin-service.js";
import { adminSecurity, createRouter } from "../router.js";

const listCheckins = createRoute({
  operationId: "listCheckins",
  method: "get",
  path: "/admin/shelters/{shelterId}/checkins",
  tags: ["Admin"],
  summary: "避難者一覧",
  description:
    "user に属性（備考を含む）を含める。属性の保存は未実装（#31）なので、属性は null を返す。",
  security: adminSecurity,
  request: { params: ShelterIdParam, query: AdminCheckinQuery },
  responses: {
    200: jsonContent(AdminCheckinItems, "避難者一覧"),
    ...errorResponses("INVALID_REQUEST", "UNAUTHORIZED", "SHELTER_NOT_FOUND"),
  },
});

const getOccupantSummary = createRoute({
  operationId: "getOccupantSummary",
  method: "get",
  path: "/admin/shelters/{shelterId}/checkins/summary",
  tags: ["Admin"],
  summary: "滞在者の属性別の人数",
  description: [
    "activeな災害で、いま避難所に滞在している（チェックアウトしていない）人を、年齢区分・性別ごとに数える。",
    "- 年齢区分はリクエスト時点の日本時間の年月で計算する。",
    "- activeな災害がなければ、エラーにせずすべて 0 を返す。",
    "- 未実装（#31）。501 NOT_IMPLEMENTED を返す。",
  ].join("\n"),
  security: adminSecurity,
  request: { params: ShelterIdParam },
  responses: {
    200: jsonContent(ShelterOccupantSummary, "属性別の人数"),
    ...errorResponses("INVALID_REQUEST", "UNAUTHORIZED", "SHELTER_NOT_FOUND"),
  },
});

const proxyCheckin = createRoute({
  operationId: "proxyCheckin",
  method: "post",
  path: "/admin/shelters/{shelterId}/checkins",
  tags: ["Admin"],
  summary: "代理チェックイン（優先度低）",
  description:
    "スマホを持たない人を運営者が代理でチェックインする。ユーザー（と単独の世帯）を同時に作成する。",
  security: adminSecurity,
  request: { params: ShelterIdParam, body: jsonBody(ProxyCheckinRequest) },
  responses: {
    201: jsonContent(ProxyCheckinResponse, "作成したユーザーとチェックイン"),
    ...errorResponses(
      "INVALID_REQUEST",
      "UNAUTHORIZED",
      "SHELTER_NOT_FOUND",
      "NO_ACTIVE_DISASTER",
    ),
  },
});

const proxyCheckout = createRoute({
  operationId: "proxyCheckout",
  method: "post",
  path: "/admin/checkins/{checkinId}/checkout",
  tags: ["Admin"],
  summary: "代理チェックアウト",
  description: "世帯の制約なしにチェックアウトする。",
  security: adminSecurity,
  request: { params: CheckinIdParam },
  responses: {
    200: jsonContent(Checkin, "更新後のチェックイン"),
    ...errorResponses(
      "INVALID_REQUEST",
      "UNAUTHORIZED",
      "CHECKIN_NOT_FOUND",
      "NOT_CHECKED_IN",
    ),
  },
});

export const adminCheckinRoutes = createRouter()
  .openapi(listCheckins, async (c) => {
    const { shelterId } = c.req.valid("param");
    const { status } = c.req.valid("query");
    const items = await checkinService.listShelterCheckins(shelterId, {
      activeOnly: status === "active",
    });
    // TODO(#31): 保存した属性を返す
    return c.json(
      {
        items: items.map((item) => ({
          ...item,
          user: { ...item.user, ...EMPTY_ATTRIBUTES },
        })),
      },
      200,
    );
  })
  .openapi(getOccupantSummary, () => notImplemented())
  .openapi(proxyCheckin, () => notImplemented())
  .openapi(proxyCheckout, async (c) => {
    const { checkinId } = c.req.valid("param");
    return c.json(await checkinService.proxyCheckout(checkinId), 200);
  });
