import { z } from "@hono/zod-openapi";
import { CONSUMPTION_TYPES } from "../db/schema.js";
import { DateTime, queryNumber, Uuid } from "./common.js";
import { ShelterRef, ShelterSummary } from "./shelter.js";
import { SupplyRef } from "./supply.js";

export const LOCATION_POINTS_MAX = 100;
export const FORECAST_DAYS_MAX = 14;

/**
 * OS が値を取れなかったときの無効値（iOS の speed・course は -1）を null にする。
 * 無効値の点が1つあるだけでまとめて送った点がすべて 400 にならないようにする。
 */
const invalidAsNull = <T extends z.ZodType>(schema: T) =>
  z
    .preprocess(
      (value) => (typeof value === "number" && value < 0 ? null : value),
      schema.nullable(),
    )
    .optional();

export const LocationPointInput = z
  .object({
    latitude: z.number().min(-90).max(90).openapi({ example: 35.6815 }),
    longitude: z.number().min(-180).max(180).openapi({ example: 139.7665 }),
    accuracy: z.number().openapi({
      description:
        "水平精度（m）。100 を超える点と、無効値（iOS の -1 など負の値）の点は保存しない（リクエスト全体はエラーにしない）",
      example: 12.5,
    }),
    // 負の値は invalidAsNull が null にするので、下限は書かない（OpenAPI で -1 を不正に見せない）
    speed: invalidAsNull(z.number()).openapi({
      description:
        "OS が算出した速さ（m/s）。負の値（iOS の -1 など、取れなかったときの無効値）は null として扱う",
      example: 1.1,
    }),
    heading: invalidAsNull(z.number().lt(360)).openapi({
      description:
        "OS が算出した進行方向（真北から時計回りの度、0以上360未満）。負の値（無効値）は null として扱う",
      example: 42,
    }),
    isMocked: z.boolean().optional().openapi({
      description: "偽装された位置か（Android）。true の点は保存しない",
      example: false,
    }),
    recordedAt: DateTime.openapi({
      description:
        "端末で測位した日時。サーバーの時刻より5分を超えて未来の点と、60分より前の点は保存しない",
    }),
  })
  .openapi("LocationPointInput");

export const PostLocationsRequest = z
  .object({
    points: z.array(LocationPointInput).min(1).max(LOCATION_POINTS_MAX),
    declaredShelterId: Uuid.nullable().optional().openapi({
      description:
        "利用者がアプリで行き先として選んだ避難所のID。null または省略時は申告なし",
    }),
  })
  .openapi("PostLocationsRequest");

export const PostLocationsResponse = z
  .object({
    tracking: z.boolean().openapi({
      description:
        "false なら activeな災害がないか本人が滞在中。アプリは定期送信を止める",
      example: true,
    }),
    acceptedCount: z.number().int().openapi({
      description: "実際に保存した点の数",
      example: 1,
    }),
  })
  .openapi("PostLocationsResponse");

const ForecastWindow = z
  .object({
    observed: z.number().int().openapi({
      description:
        "アプリの位置情報から把握できている未チェックインの世帯人数（補正前）",
      example: 6,
    }),
    estimated: z.number().int().openapi({
      description:
        "カバー率で割り戻した推定人数（observed が 0 なら 0、それ以外は ceil(observed / coverage.rate)）",
      example: 12,
    }),
  })
  .openapi("ForecastWindow");

export const ForecastCoverage = z
  .object({
    rate: z.number().openapi({ example: 0.5 }),
    source: z.enum(["shelter", "overall", "default"]).openapi({
      description:
        "shelter: その避難所の実測 / overall: 災害全体の実測 / default: 初期値",
    }),
    sampleSize: z.number().int().openapi({
      description:
        "カバー率の分母のチェックイン人数（default のときはその避難所の累計チェックイン人数）",
      example: 24,
    }),
  })
  .openapi("ForecastCoverage");

export const ArrivalForecastItem = z
  .object({
    shelter: ShelterSummary,
    coverage: ForecastCoverage,
    within30Min: ForecastWindow,
    within60Min: ForecastWindow,
    within180Min: ForecastWindow,
    byMethod: z
      .object({
        nearby: z.number().int(),
        declared: z.number().int(),
        heading: z.number().int(),
        osHeading: z.number().int(),
        paused: z.number().int(),
      })
      .openapi({
        description: "180分以内の observed の判定方法別の内訳",
      }),
  })
  .openapi("ArrivalForecastItem");

export const ArrivalForecastResponse = z
  .object({
    disasterId: Uuid.nullable().openapi({
      description: "activeな災害。なければ null（全避難所の予測人数は 0）",
    }),
    calculatedAt: DateTime,
    items: z.array(ArrivalForecastItem),
  })
  .openapi("ArrivalForecastResponse");

export const SupplyForecastQuery = z.object({
  days: queryNumber(
    z.coerce.number().int().min(1).max(FORECAST_DAYS_MAX).default(1),
  ).openapi({
    param: { name: "days", in: "query" },
    description: "想定日数（1〜14の整数、省略時は1）",
    example: 1,
  }),
});

export const SupplyForecastItem = z
  .object({
    supply: SupplyRef.extend({
      consumptionType: z.enum(CONSUMPTION_TYPES),
      quantityPerPerson: z.number().openapi({ example: 3 }),
    }),
    targetCount: z.number().int().openapi({
      description:
        "対象人数。全員対象の物資は currentOccupancy + forecastArrivals、対象属性がある物資は属性補完後の人数の切り上げ",
      example: 162,
    }),
    currentStock: z.number().int().openapi({ example: 400 }),
    required: z.number().int().openapi({
      description:
        "daily: ceil(targetCount × quantityPerPerson × days)、per_person: ceil(targetCount × quantityPerPerson)",
      example: 486,
    }),
    balance: z.number().int().openapi({
      description: "currentStock - required（正なら余剰、負なら不足）",
      example: -86,
    }),
  })
  .openapi("SupplyForecastItem");

export const SupplyTransfer = z
  .object({
    supply: SupplyRef,
    fromShelter: ShelterRef,
    toShelter: ShelterRef,
    quantity: z.number().int().openapi({ example: 86 }),
    distanceMeters: z.number().int().openapi({
      description: "避難所間の直線距離（m、四捨五入）",
      example: 5820,
    }),
  })
  .openapi("SupplyTransfer");

export const SupplyForecastResponse = z
  .object({
    disasterId: Uuid.nullable(),
    calculatedAt: DateTime,
    days: z.number().int().openapi({ example: 1 }),
    shelters: z.array(
      z.object({
        shelter: ShelterSummary,
        forecastArrivals: z.number().int().openapi({
          description:
            "180分以内の補正後予測到着人数（within180Min.estimated）",
          example: 30,
        }),
        supplies: z.array(SupplyForecastItem),
      }),
    ),
    transfers: z.array(SupplyTransfer).openapi({
      description:
        "不足量が大きい避難所から順に、直線距離が近い余剰避難所から引き当てた移送の提案",
    }),
  })
  .openapi("SupplyForecastResponse");
