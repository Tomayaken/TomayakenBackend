import { createRoute } from "@hono/zod-openapi";
import { errorResponses, jsonContent } from "../../schemas/common.js";
import {
  ArrivalForecastResponse,
  SupplyForecastQuery,
  SupplyForecastResponse,
} from "../../schemas/forecast.js";
import * as forecastService from "../../services/forecast-service.js";
import { adminSecurity, createRouter } from "../router.js";

const getArrivalForecast = createRoute({
  operationId: "getArrivalForecast",
  method: "get",
  path: "/admin/forecast/arrivals",
  tags: ["Forecast"],
  summary: "避難所ごとの到着予測",
  description: [
    "避難所ごとの30分 / 60分 / 180分以内の到着予測人数（累積）と、適用したカバー率を返す。個人の位置は返さない。",
    "- observed はアプリで把握している人数、estimated はカバー率で割り戻した推定人数。",
    "- activeな災害がない場合は、disasterId: null で全避難所の予測人数を 0（カバー率は初期値）として返す。",
    "- リクエストのたびに計算する。管理画面は30秒おきのポーリングを想定する。",
  ].join("\n"),
  security: adminSecurity,
  responses: {
    200: jsonContent(ArrivalForecastResponse, "避難所ごとの到着予測"),
    ...errorResponses("UNAUTHORIZED"),
  },
});

const getSupplyForecast = createRoute({
  operationId: "getSupplyForecast",
  method: "get",
  path: "/admin/forecast/supplies",
  tags: ["Forecast"],
  summary: "物資の過不足と移送の提案",
  description: [
    "現在人数と180分以内の補正後予測到着人数をもとに、避難所ごとの物資の過不足と、余剰避難所から不足避難所への移送の提案を返す。",
    "- 対象属性がある物資は、属性が未入力の人やアプリで把握できない人の分を、滞在者・受付の代理登録者の割合で見積もる。",
    "- activeな災害がない場合は、disasterId: null・forecastArrivals: 0（currentOccupancy: 0）として現在在庫を返す。",
    "- 実際の移送は既存の入庫・配布 API で行う。",
  ].join("\n"),
  security: adminSecurity,
  request: { query: SupplyForecastQuery },
  responses: {
    200: jsonContent(SupplyForecastResponse, "物資の過不足と移送の提案"),
    ...errorResponses("INVALID_REQUEST", "UNAUTHORIZED"),
  },
});

export const adminForecastRoutes = createRouter()
  .openapi(getArrivalForecast, async (c) =>
    c.json(await forecastService.getArrivalForecast(), 200),
  )
  .openapi(getSupplyForecast, async (c) => {
    const { days } = c.req.valid("query");
    return c.json(await forecastService.getSupplyForecast(days), 200);
  });
