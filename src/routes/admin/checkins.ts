import { createRoute } from "@hono/zod-openapi";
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
import * as checkinService from "../../services/checkin-service.js";
import { adminSecurity, createRouter } from "../router.js";

const listCheckins = createRoute({
  operationId: "listCheckins",
  method: "get",
  path: "/admin/shelters/{shelterId}/checkins",
  tags: ["Admin"],
  summary: "避難者一覧",
  description: "user に保存済みの属性と年齢区分を含める。",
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
    "activeな災害で、いま避難所に滞在している（チェックアウトしていない）人を、年齢区分・性別・配慮項目ごとに数える。",
    "- 年齢区分はリクエスト時点の日本時間の年月で計算する。",
    "- activeな災害がなければ、エラーにせずすべて 0 を返す。",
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
  summary: "代理チェックイン",
  description: [
    "アプリを使っていない人を、避難所の受付で運営者が代わりにチェックインする。",
    "- 一緒に来たグループ（単身または家族など）を1回で登録する。グループで1つの新しい世帯を作り、メンバーごとに端末を持たない利用者とチェックインを作る。",
    "- 名前は任意。省略したメンバーは「名前未入力」という名前で登録する。属性もすべて任意。",
    "- チェックインは active な災害に紐づき、受付で登録したもの（registered_by = admin）として記録する。到着予測のカバー率の計算に使う。",
    "- いつも新しい利用者を作るので、別の避難所に滞在中（ALREADY_CHECKED_IN）にはならない。",
    "- 全員分を1トランザクションで処理し、失敗したら誰も登録しない。",
  ].join("\n"),
  security: adminSecurity,
  request: { params: ShelterIdParam, body: jsonBody(ProxyCheckinRequest) },
  responses: {
    201: jsonContent(
      ProxyCheckinResponse,
      "作成した世帯と、メンバーごとの利用者とチェックイン",
    ),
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
    return c.json({ items }, 200);
  })
  .openapi(getOccupantSummary, async (c) => {
    const { shelterId } = c.req.valid("param");
    return c.json(await checkinService.getOccupantSummary(shelterId), 200);
  })
  .openapi(proxyCheckin, async (c) => {
    const { shelterId } = c.req.valid("param");
    const { members } = c.req.valid("json");
    return c.json(await checkinService.proxyCheckIn(shelterId, members), 201);
  })
  .openapi(proxyCheckout, async (c) => {
    const { checkinId } = c.req.valid("param");
    return c.json(await checkinService.proxyCheckout(checkinId), 200);
  });
