import { describe, expect, it } from "vitest";
import {
  aggregateArrivals,
  analyzeMotion,
  clampSpeedMps,
  computeCoverage,
  correctedCount,
  etaMinutes,
  FORECAST_PARAMS,
  forecastHousehold,
  headingDestination,
  isUsablePoint,
  type LocationPoint,
  movingThresholdMeters,
  predictDestination,
  representativeTracker,
  type ShelterLocation,
  wasForecasted,
} from "../src/lib/arrival-forecast.js";
import { destinationPoint } from "../src/lib/geo.js";
import { minutesAgo, NOW, track } from "./forecast-helpers.js";

const HERE = { latitude: 35.68, longitude: 139.76 };
const at = (
  id: string,
  bearing: number,
  distance: number,
): ShelterLocation => ({
  id,
  ...destinationPoint(HERE, bearing, distance),
});

// docs/arrival-forecast.md 6章 例1 の避難所（現在地から見た方位と距離）
const SCHOOL = at("shelter-1-school", 55, 1200);
const COMMUNITY = at("shelter-2-community", 100, 800);
const GYM = at("shelter-3-gym", 220, 500);
const EXAMPLE_SHELTERS = [SCHOOL, COMMUNITY, GYM];

describe("例1: 1世帯の行き先と到着予定", () => {
  it("仕様の数値どおりに、移動の判定・速さ・行き先・到着予定を求める", () => {
    // しきい値 max(150, 15 × 3) = 150m。950m > 150m なので移動している
    expect(movingThresholdMeters(15)).toBe(150);
    expect(950).toBeGreaterThan(movingThresholdMeters(15));
    // 速さ 0.95km ÷ 0.25時間 = 時速3.8km（範囲内なのでそのまま）
    const speed = 950 / (15 * 60);
    expect(speed * 3.6).toBeCloseTo(3.8, 10);
    expect(clampSpeedMps(speed)).toBe(speed);
    // 向き40°: 第一小学校（差15°）だけが候補。中央公民館（差60°）・市民体育館（後方）は外れる
    const target = headingDestination(HERE, 40, EXAMPLE_SHELTERS);
    expect(target?.shelter.id).toBe(SCHOOL.id);
    expect(target?.distance).toBeCloseTo(1200, 3);
    // 到着予定 = 1.2km × 1.3 ÷ 時速3.8km ≈ 25分
    expect(Math.round(etaMinutes(1200, speed))).toBe(25);
  });

  it("位置の履歴から第一小学校へ heading で約25分と予測し、世帯3人を各時間幅に数える", () => {
    // 時速3.8km・向き40°で15分歩いて現在地に着いた（精度15m、2分おき）
    const points = track({
      end: HERE,
      bearing: 40,
      speedKmh: 3.8,
      fromAgo: 14,
    });
    const motion = analyzeMotion(points);
    expect(motion).toMatchObject({ status: "moving", source: "points" });
    if (motion.status !== "moving") throw new Error("not moving");
    expect(motion.bearing).toBeCloseTo(40, 0);
    expect(motion.speedMps * 3.6).toBeCloseTo(3.8, 1);

    const destination = forecastHousehold(
      [{ userId: "u1", points }],
      EXAMPLE_SHELTERS,
      NOW,
    );
    expect(destination).toMatchObject({
      shelterId: SCHOOL.id,
      method: "heading",
    });
    expect(destination?.etaMinutes).toBeCloseTo(24.63, 1);

    if (!destination) throw new Error("no destination");
    const counts = aggregateArrivals(
      [{ ...destination, memberIds: ["u1", "u2", "u3"] }],
      EXAMPLE_SHELTERS.map((s) => s.id),
    );
    expect(counts.get(SCHOOL.id)).toMatchObject({
      within30Min: 3,
      within60Min: 3,
      within180Min: 3,
      byMethod: { heading: 3 },
    });
    expect(counts.get(COMMUNITY.id)?.within180Min).toBe(0);
  });
});

describe("例2: カバー率による補正", () => {
  it("第一小学校の実測カバー率 8 ÷ 20 = 0.4 で割り戻す", () => {
    const coverage = computeCoverage(
      { total: 20, forecasted: 8 },
      { total: 50, forecasted: 30 },
    );
    expect(coverage).toEqual({ rate: 0.4, source: "shelter", sampleSize: 20 });
    expect(correctedCount(6, coverage.rate)).toBe(15);
    expect(correctedCount(11, coverage.rate)).toBe(28);
    expect(correctedCount(15, coverage.rate)).toBe(38);
    expect(correctedCount(0, coverage.rate)).toBe(0);
  });
});

describe("カバー率のフォールバック", () => {
  it("避難所が10人未満なら災害全体の実測を使う", () => {
    expect(
      computeCoverage(
        { total: 9, forecasted: 9 },
        { total: 10, forecasted: 3 },
      ),
    ).toEqual({ rate: 0.3, source: "overall", sampleSize: 10 });
  });

  it("全体でも10人未満なら初期値 0.5（sampleSize は避難所の累計）", () => {
    expect(
      computeCoverage({ total: 4, forecasted: 1 }, { total: 9, forecasted: 2 }),
    ).toEqual({ rate: 0.5, source: "default", sampleSize: 4 });
  });

  it("実測が下限 0.1 を下回れば 0.1（最大10倍）", () => {
    const coverage = computeCoverage(
      { total: 10, forecasted: 0 },
      { total: 10, forecasted: 0 },
    );
    expect(coverage).toEqual({ rate: 0.1, source: "shelter", sampleSize: 10 });
    expect(correctedCount(3, coverage.rate)).toBe(30);
    expect(
      computeCoverage({ total: 0, forecasted: 0 }, { total: 30, forecasted: 1 })
        .rate,
    ).toBe(0.1);
  });
});

describe("差分判定に必要な点（analyzeMotion）", () => {
  const walk = (fromAgo: number, every: number) =>
    track({ end: HERE, bearing: 40, speedKmh: 4, fromAgo, every });

  it("3点未満、または最初から最後まで5分未満ならデータ不足", () => {
    expect(analyzeMotion(walk(4, 2))).toEqual({ status: "insufficient" });
    expect(analyzeMotion(walk(6, 6))).toEqual({ status: "insufficient" });
    expect(analyzeMotion(walk(14, 7))).toMatchObject({ status: "stationary" });
  });

  it("精度の中央値が大きいと、移動とみなす距離も大きくなる", () => {
    expect(movingThresholdMeters(80)).toBe(240);
    // 15分で約1km 進んでも、精度400m（中央値 × 3 = 1200m）なら止まっている扱い
    const noisy = walk(14, 2).map((p) => ({ ...p, accuracy: 400 }));
    expect(analyzeMotion(noisy)).toEqual({ status: "stationary" });
    expect(analyzeMotion(walk(14, 2))).toMatchObject({ status: "moving" });
  });
});

describe("行き先の判定（predictDestination）", () => {
  it("最新の点が避難所から100m以内なら nearby（到着予定0分）", () => {
    const points = track({ end: destinationPoint(SCHOOL, 0, 80), fromAgo: 0 });
    expect(predictDestination(points, EXAMPLE_SHELTERS, NOW)).toEqual({
      shelterId: SCHOOL.id,
      etaMinutes: 0,
      method: "nearby",
    });
  });

  it("止まっていても行き先の申告があれば declared（時速4kmで到着予定を求める）", () => {
    const points = track({
      end: HERE,
      fromAgo: 14,
      declaredShelterId: COMMUNITY.id,
    });
    const destination = predictDestination(points, EXAMPLE_SHELTERS, NOW);
    expect(destination).toMatchObject({
      shelterId: COMMUNITY.id,
      method: "declared",
    });
    // 800m × 1.3 ÷ 時速4km = 15.6分
    expect(destination?.etaMinutes).toBeCloseTo(15.6, 1);
  });

  it("申告があっても直近30分以上止まり続けていれば外す", () => {
    const points = track({
      end: HERE,
      fromAgo: 44,
      declaredShelterId: COMMUNITY.id,
    });
    expect(predictDestination(points, EXAMPLE_SHELTERS, NOW)).toBeUndefined();
  });

  it("申告は進行方向より優先し、移動中の速さで到着予定を求める", () => {
    const points = track({
      end: HERE,
      bearing: 40,
      speedKmh: 3.8,
      fromAgo: 14,
      declaredShelterId: GYM.id,
    });
    const destination = predictDestination(points, EXAMPLE_SHELTERS, NOW);
    expect(destination).toMatchObject({
      shelterId: GYM.id,
      method: "declared",
    });
    expect(destination?.etaMinutes).toBeCloseTo(
      (500 * 1.3) / (3.8 / 3.6) / 60,
      0,
    );
  });

  it("点が足りなくても OS の速さ・向きが有効なら os_heading", () => {
    const [point] = track({ end: HERE, fromAgo: 0 });
    if (!point) throw new Error("no point");
    const destination = predictDestination(
      [{ ...point, speed: 1.2, heading: 50 }],
      EXAMPLE_SHELTERS,
      NOW,
    );
    expect(destination).toMatchObject({
      shelterId: SCHOOL.id,
      method: "os_heading",
    });
    // 1.2m/s（時速4.32km）のまま使う
    expect(destination?.etaMinutes).toBeCloseTo((1200 * 1.3) / 1.2 / 60, 1);
  });

  it("OS の速さが 0.5m/s 未満なら、点が足りないので数えない", () => {
    const [point] = track({ end: HERE, fromAgo: 0 });
    if (!point) throw new Error("no point");
    expect(
      predictDestination(
        [{ ...point, speed: 0.4, heading: 50 }],
        EXAMPLE_SHELTERS,
        NOW,
      ),
    ).toBeUndefined();
  });

  it("直近15分は止まっていても、15〜45分前に避難所へ向かっていれば paused", () => {
    const pausedAt = destinationPoint(SCHOOL, 235, 1000);
    const points = [
      ...track({
        end: pausedAt,
        bearing: 55,
        speedKmh: 4,
        fromAgo: 44,
        toAgo: 16,
      }),
      ...track({ end: pausedAt, fromAgo: 14 }),
    ];
    const destination = predictDestination(points, EXAMPLE_SHELTERS, NOW);
    expect(destination).toMatchObject({
      shelterId: SCHOOL.id,
      method: "paused",
    });
    // 現在地から 1000m × 1.3 ÷ 時速4km = 19.5分
    expect(destination?.etaMinutes).toBeCloseTo(19.5, 1);
  });

  it("直近15分も15〜45分前も止まっていれば（30分停止）数えない", () => {
    const points = track({ end: HERE, fromAgo: 44 });
    expect(predictDestination(points, EXAMPLE_SHELTERS, NOW)).toBeUndefined();
  });

  it("直近15分が止まっていて、それより前の点がなければ判定待ちで数えない", () => {
    const points = track({ end: HERE, fromAgo: 14 });
    expect(predictDestination(points, EXAMPLE_SHELTERS, NOW)).toBeUndefined();
  });

  it("移動の向きから ±45° 以内に避難所がなければ数えない", () => {
    // 向き160°: 第一小学校（差105°）・中央公民館（差60°）・市民体育館（差60°）
    const points = track({
      end: HERE,
      bearing: 160,
      speedKmh: 4,
      fromAgo: 14,
    });
    expect(predictDestination(points, EXAMPLE_SHELTERS, NOW)).toBeUndefined();
  });

  it("速さは時速2〜6kmに収める", () => {
    expect(clampSpeedMps(20) * 3.6).toBeCloseTo(6, 10);
    expect(clampSpeedMps(0.1) * 3.6).toBeCloseTo(2, 10);
    // 車で時速30km → 時速6kmとして到着予定を求める
    const points = track({ end: HERE, bearing: 55, speedKmh: 30, fromAgo: 14 });
    const destination = predictDestination(points, EXAMPLE_SHELTERS, NOW);
    expect(destination?.etaMinutes).toBeCloseTo(
      (1200 * 1.3) / (6 / 3.6) / 60,
      1,
    );
  });

  it("精度の悪い点・未来の点・60分より前の点は使わない", () => {
    const now = NOW;
    const base = { accuracy: 10, recordedAt: minutesAgo(1) };
    expect(isUsablePoint(base, now)).toBe(true);
    expect(isUsablePoint({ ...base, accuracy: 100 }, now)).toBe(true);
    expect(isUsablePoint({ ...base, accuracy: 100.1 }, now)).toBe(false);
    expect(isUsablePoint({ ...base, isMocked: true }, now)).toBe(false);
    // 精度の無効値（iOS の -1）は使わない
    expect(isUsablePoint({ ...base, accuracy: -1 }, now)).toBe(false);
    // 端末の時計の進みとして5分先までは許す
    expect(isUsablePoint({ ...base, recordedAt: minutesAgo(-5) }, now)).toBe(
      true,
    );
    expect(isUsablePoint({ ...base, recordedAt: minutesAgo(-5.1) }, now)).toBe(
      false,
    );
    expect(isUsablePoint({ ...base, recordedAt: minutesAgo(60) }, now)).toBe(
      true,
    );
    expect(isUsablePoint({ ...base, recordedAt: minutesAgo(61) }, now)).toBe(
      false,
    );

    // 精度の悪い点だけが避難所の近くにあっても nearby にしない
    const points: LocationPoint[] = [
      ...track({ end: HERE, fromAgo: 14 }),
      {
        ...track({ end: SCHOOL, fromAgo: 0 })[0],
        accuracy: 150,
      } as LocationPoint,
    ];
    expect(predictDestination(points, EXAMPLE_SHELTERS, NOW)).toBeUndefined();
  });
});

describe("送信が止まった人と経過時間", () => {
  it("最新の点からの経過時間を到着予定から引く", () => {
    // 例1と同じ歩き方で、最新の点が5分前
    const points = track({
      end: HERE,
      bearing: 40,
      speedKmh: 3.8,
      fromAgo: 19,
      toAgo: 5,
    });
    const destination = predictDestination(points, EXAMPLE_SHELTERS, NOW);
    expect(destination).toMatchObject({
      shelterId: SCHOOL.id,
      method: "heading",
    });
    expect(destination?.etaMinutes).toBeCloseTo(24.63 - 5, 1);
  });

  it("経過時間が到着予定を超えても 0 分未満にはしない", () => {
    // 第一小学校の150m手前を時速4kmで歩いていて、最新の点が10分前
    const points = track({
      end: destinationPoint(SCHOOL, 235, 150),
      bearing: 55,
      speedKmh: 4,
      fromAgo: 24,
      toAgo: 10,
    });
    expect(predictDestination(points, EXAMPLE_SHELTERS, NOW)).toMatchObject({
      shelterId: SCHOOL.id,
      etaMinutes: 0,
    });
  });

  it("最新の点が15分より古ければ数えない", () => {
    const walk = (toAgo: number) =>
      track({
        end: HERE,
        bearing: 40,
        speedKmh: 3.8,
        fromAgo: toAgo + 14,
        toAgo,
      });
    expect(predictDestination(walk(15), EXAMPLE_SHELTERS, NOW)).toBeDefined();
    expect(predictDestination(walk(16), EXAMPLE_SHELTERS, NOW)).toBeUndefined();
    // 近傍・申告でも同じ
    const nearby = track({ end: SCHOOL, fromAgo: 16, toAgo: 16 });
    expect(predictDestination(nearby, EXAMPLE_SHELTERS, NOW)).toBeUndefined();
  });
});

describe("世帯の代表と180分の上限", () => {
  it("最新の有効な点を持つ1人を代表にする", () => {
    const older = {
      userId: "a",
      points: track({ end: HERE, fromAgo: 10, toAgo: 4 }),
    };
    const newer = {
      userId: "b",
      points: track({ end: HERE, fromAgo: 6, toAgo: 2 }),
    };
    expect(representativeTracker([older, newer], NOW)?.userId).toBe("b");
    expect(representativeTracker([], NOW)).toBeUndefined();
  });

  it("到着予定が180分を超える世帯は数えない", () => {
    const far = at("far", 55, 13_000);
    const points = track({ end: HERE, bearing: 55, speedKmh: 4, fromAgo: 14 });
    // 13km × 1.3 ÷ 時速4km ≈ 253分
    expect(predictDestination(points, [far], NOW)?.etaMinutes).toBeGreaterThan(
      FORECAST_PARAMS.maxEtaMinutes,
    );
    expect(
      forecastHousehold([{ userId: "a", points }], [far], NOW),
    ).toBeUndefined();
    const counts = aggregateArrivals(
      [
        {
          shelterId: "far",
          etaMinutes: 181,
          method: "heading",
          memberIds: ["a"],
        },
      ],
      ["far"],
    );
    expect(counts.get("far")?.within180Min).toBe(0);
  });

  it("時間幅は累積で数える", () => {
    const counts = aggregateArrivals(
      [
        { shelterId: "s", etaMinutes: 30, method: "heading", memberIds: ["a"] },
        {
          shelterId: "s",
          etaMinutes: 45,
          method: "paused",
          memberIds: ["b", "c"],
        },
        {
          shelterId: "s",
          etaMinutes: 180,
          method: "declared",
          memberIds: ["d"],
        },
      ],
      ["s"],
    );
    expect(counts.get("s")).toEqual({
      within30Min: 1,
      within60Min: 3,
      within180Min: 4,
      byMethod: {
        nearby: 0,
        declared: 1,
        heading: 1,
        os_heading: 0,
        paused: 2,
      },
    });
  });
});

describe("チェックイン時の was_forecasted", () => {
  const atSchool = destinationPoint(SCHOOL, 0, 30);

  it("受付で初めて1点だけ送った直後は false", () => {
    const trackers = [
      { userId: "a", points: track({ end: atSchool, fromAgo: 0 }) },
    ];
    expect(wasForecasted(trackers, SCHOOL.id, EXAMPLE_SHELTERS, NOW)).toBe(
      false,
    );
  });

  it("nearby でも、最新の点より5分以上前の有効な点があれば true", () => {
    const trackers = [
      { userId: "a", points: track({ end: atSchool, fromAgo: 6, every: 6 }) },
    ];
    expect(wasForecasted(trackers, SCHOOL.id, EXAMPLE_SHELTERS, NOW)).toBe(
      true,
    );
  });

  it("nearby でも、その避難所から100mより外の有効な点があれば true", () => {
    const points = [
      ...track({ end: destinationPoint(SCHOOL, 0, 300), fromAgo: 2, toAgo: 2 }),
      ...track({ end: atSchool, fromAgo: 0 }),
    ];
    expect(
      wasForecasted(
        [{ userId: "a", points }],
        SCHOOL.id,
        EXAMPLE_SHELTERS,
        NOW,
      ),
    ).toBe(true);
  });

  it("向かっていた避難所なら true、別の避難所なら false", () => {
    const points = track({
      end: HERE,
      bearing: 40,
      speedKmh: 3.8,
      fromAgo: 14,
    });
    const trackers = [{ userId: "a", points }];
    expect(wasForecasted(trackers, SCHOOL.id, EXAMPLE_SHELTERS, NOW)).toBe(
      true,
    );
    expect(wasForecasted(trackers, GYM.id, EXAMPLE_SHELTERS, NOW)).toBe(false);
    expect(wasForecasted([], SCHOOL.id, EXAMPLE_SHELTERS, NOW)).toBe(false);
  });
});
