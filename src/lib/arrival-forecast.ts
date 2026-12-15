import {
  angleDifference,
  bearingDegrees,
  distanceMeters,
  type LatLng,
} from "./geo.js";

/**
 * 到着予測とカバー率補正のパラメータ（docs/arrival-forecast.md「7. パラメータ一覧」）。
 * デモや実測に合わせて調整するときはここを変える。
 */
export type ForecastParams = {
  /** 判定に使う時間（分） */
  readonly windowMinutes: number;
  /** 差分で判定するのに必要な最低限の点数 */
  readonly minPoints: number;
  /** 差分で判定するのに必要な最初の点から最後の点までの時間（分） */
  readonly minSpanMinutes: number;
  /** 精度の上限（m）。これを超える点は使わない */
  readonly maxAccuracyMeters: number;
  /** 移動とみなす距離（m） */
  readonly movingDistanceMeters: number;
  /** 移動とみなす距離の、点の精度の中央値に対する倍率 */
  readonly movingAccuracyFactor: number;
  /** 方位の許容範囲（±度） */
  readonly headingToleranceDegrees: number;
  /** 迂回係数（道のり ÷ 直線距離） */
  readonly detourFactor: number;
  /** 移動中の速さの下限（km/h） */
  readonly minSpeedKmh: number;
  /** 移動中の速さの上限（km/h） */
  readonly maxSpeedKmh: number;
  /** 点が足りないときに OS の speed / heading を採用する速さの下限（m/s） */
  readonly osSpeedMinMps: number;
  /** 到着済みとみなす避難所からの半径（m） */
  readonly nearbyRadiusMeters: number;
  /**
   * 立ち止まり中の再判定に使う範囲（最新の点から何分前まで）。
   * 直近 windowMinutes と、この範囲の両方で止まっていれば予測から外す
   * （「予測から外すまでの停止時間 30分」はこの2つの範囲で表す）
   */
  readonly pausedLookbackMinutes: number;
  /** 立ち止まり中・申告先へまだ移動していない人の想定速度（km/h） */
  readonly assumedSpeedKmh: number;
  /** 集計する最大到着予定（分） */
  readonly maxEtaMinutes: number;
  /** 位置の保持期間（分） */
  readonly retentionMinutes: number;
  /** 端末の時計の進みとして許す、サーバーの現在時刻より先の recordedAt（分） */
  readonly futureToleranceMinutes: number;
  /** 予測に使う最新の点の古さの上限（分）。これより前から送っていない世帯は数えない */
  readonly maxLatestPointAgeMinutes: number;
  /** nearby で一致したチェックインを was_forecasted にするのに必要な、最新の点より前の有効な点の古さ（分） */
  readonly forecastedMinHistoryMinutes: number;
  /** カバー率の初期値 */
  readonly coverageDefaultRate: number;
  /** カバー率を実測に切り替えるチェックイン人数 */
  readonly coverageMinSampleSize: number;
  /** 実測カバー率の下限 */
  readonly coverageMinRate: number;
};

export const FORECAST_PARAMS: ForecastParams = {
  windowMinutes: 15,
  minPoints: 3,
  minSpanMinutes: 5,
  maxAccuracyMeters: 100,
  movingDistanceMeters: 150,
  movingAccuracyFactor: 3,
  headingToleranceDegrees: 45,
  detourFactor: 1.3,
  minSpeedKmh: 2,
  maxSpeedKmh: 6,
  osSpeedMinMps: 0.5,
  nearbyRadiusMeters: 100,
  pausedLookbackMinutes: 45,
  assumedSpeedKmh: 4,
  maxEtaMinutes: 180,
  retentionMinutes: 60,
  futureToleranceMinutes: 5,
  maxLatestPointAgeMinutes: 15,
  forecastedMinHistoryMinutes: 5,
  coverageDefaultRate: 0.5,
  coverageMinSampleSize: 10,
  coverageMinRate: 0.1,
};

const MINUTE_MS = 60_000;

const kmhToMps = (kmh: number) => kmh / 3.6;

/** 浮動小数の誤差で整数がわずかに超えても1つ上にしない切り上げ */
export function ceilCount(value: number): number {
  // 0 のとき Math.ceil(-1e-9) は -0 になるので、+ 0 で 0 にそろえる
  return Math.ceil(value - 1e-9) + 0;
}

export type LocationPoint = LatLng & {
  /** 水平精度（m） */
  accuracy: number;
  /** OS が算出した速さ（m/s） */
  speed: number | null;
  /** OS が算出した進行方向（度） */
  heading: number | null;
  recordedAt: Date;
  declaredShelterId: string | null;
};

export type ShelterLocation = LatLng & { id: string };

export type ArrivalMethod =
  | "nearby"
  | "declared"
  | "heading"
  | "os_heading"
  | "paused";

export type Destination = {
  shelterId: string;
  etaMinutes: number;
  method: ArrivalMethod;
};

/**
 * 保存・予測に使える点か（① 使えない点を除く）。
 * 精度が無効（負）または上限を超える点、偽装された点、未来の点、保持期間より前の点は使わない。
 * 端末の時計の進みを見込み、数分先（futureToleranceMinutes）までは未来とみなさない。
 */
export function isUsablePoint(
  point: { accuracy: number; recordedAt: Date; isMocked?: boolean },
  now: Date,
  params: ForecastParams = FORECAST_PARAMS,
): boolean {
  const t = point.recordedAt.getTime();
  return (
    point.accuracy >= 0 &&
    point.accuracy <= params.maxAccuracyMeters &&
    !point.isMocked &&
    t <= now.getTime() + params.futureToleranceMinutes * MINUTE_MS &&
    t >= now.getTime() - params.retentionMinutes * MINUTE_MS
  );
}

function usablePoints<T extends LocationPoint>(
  points: readonly T[],
  now: Date,
  params: ForecastParams,
): T[] {
  return points
    .filter((p) => isUsablePoint(p, now, params))
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
}

/** 移動とみなす距離のしきい値（m）: max(150m, 精度の中央値 × 3) */
export function movingThresholdMeters(
  medianAccuracy: number,
  params: ForecastParams = FORECAST_PARAMS,
): number {
  return Math.max(
    params.movingDistanceMeters,
    medianAccuracy * params.movingAccuracyFactor,
  );
}

/** 移動中の速さ（m/s）を時速2〜6kmの範囲に収める */
export function clampSpeedMps(
  speedMps: number,
  params: ForecastParams = FORECAST_PARAMS,
): number {
  return Math.min(
    kmhToMps(params.maxSpeedKmh),
    Math.max(kmhToMps(params.minSpeedKmh), speedMps),
  );
}

/** 到着予定（分）= 直線距離 × 迂回係数 ÷ 速さ */
export function etaMinutes(
  distance: number,
  speedMps: number,
  params: ForecastParams = FORECAST_PARAMS,
): number {
  return (distance * params.detourFactor) / speedMps / 60;
}

export type Motion =
  | {
      status: "moving";
      source: "points" | "os";
      /** 移動の向き（度） */
      bearing: number;
      /** 速さ（m/s、範囲に収める前） */
      speedMps: number;
      /** 向きを判定した時点の位置（範囲の最後の点） */
      origin: LatLng;
    }
  | { status: "stationary" }
  | { status: "insufficient" };

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

function average(points: readonly LocationPoint[]) {
  const n = points.length;
  return {
    latitude: points.reduce((s, p) => s + p.latitude, 0) / n,
    longitude: points.reduce((s, p) => s + p.longitude, 0) / n,
    time: points.reduce((s, p) => s + p.recordedAt.getTime(), 0) / n,
  };
}

/**
 * ②〜④: 時刻順の点から移動の向きと速さを求め、移動しているかを判定する。
 * 3点以上かつ最初から最後まで5分以上なければ insufficient。
 * 始点・終点は最初・最後の3点の平均位置、経過時間はそれぞれの平均時刻の差。
 * 点が6点未満だと始点と終点の3点が重なり、見かけの移動距離は短くなる（3点ちょうどなら移動していない扱い）。
 */
export function analyzeMotion(
  points: readonly LocationPoint[],
  params: ForecastParams = FORECAST_PARAMS,
): Motion {
  const first = points[0];
  const last = points.at(-1);
  if (
    !first ||
    !last ||
    points.length < params.minPoints ||
    last.recordedAt.getTime() - first.recordedAt.getTime() <
      params.minSpanMinutes * MINUTE_MS
  ) {
    return { status: "insufficient" };
  }
  const start = average(points.slice(0, 3));
  const end = average(points.slice(-3));
  const distance = distanceMeters(start, end);
  const threshold = movingThresholdMeters(
    median(points.map((p) => p.accuracy)),
    params,
  );
  if (distance <= threshold || end.time <= start.time) {
    return { status: "stationary" };
  }
  return {
    status: "moving",
    source: "points",
    bearing: bearingDegrees(start, end),
    speedMps: distance / ((end.time - start.time) / 1000),
    origin: { latitude: last.latitude, longitude: last.longitude },
  };
}

/** 点が足りないとき、最新の点の OS の speed / heading が有効ならそれを使う */
function osMotion(
  latest: LocationPoint,
  params: ForecastParams,
): Motion | undefined {
  if (
    latest.speed !== null &&
    latest.speed >= params.osSpeedMinMps &&
    latest.heading !== null
  ) {
    return {
      status: "moving",
      source: "os",
      bearing: latest.heading,
      speedMps: latest.speed,
      origin: { latitude: latest.latitude, longitude: latest.longitude },
    };
  }
  return undefined;
}

function nearest(from: LatLng, shelters: readonly ShelterLocation[]) {
  let best: { shelter: ShelterLocation; distance: number } | undefined;
  for (const shelter of shelters) {
    const distance = distanceMeters(from, shelter);
    if (
      !best ||
      distance < best.distance ||
      (distance === best.distance && shelter.id < best.shelter.id)
    ) {
      best = { shelter, distance };
    }
  }
  return best;
}

/**
 * ⑤-3: 進行方向から行き先を決める。from から見た方位と移動の向きの差が ±45° 以内の
 * 避難所のうち、最も近いもの。候補がなければ undefined（予測に含めない）。
 */
export function headingDestination(
  from: LatLng,
  bearing: number,
  shelters: readonly ShelterLocation[],
  params: ForecastParams = FORECAST_PARAMS,
) {
  return nearest(
    from,
    shelters.filter(
      (s) =>
        angleDifference(bearingDegrees(from, s), bearing) <=
        params.headingToleranceDegrees,
    ),
  );
}

/**
 * 1人の位置の履歴から、行き先の避難所と到着予定を求める（docs/arrival-forecast.md「3. 予測のアルゴリズム」①〜⑥）。
 * 予測に含めない場合は undefined。到着予定が180分を超えるかどうかはここでは見ない。
 *
 * 最新の点が15分（maxLatestPointAgeMinutes）より古ければ、送信が止まった人として数えない。
 * それより新しければ、最新の点から今までに歩いた分として経過時間を到着予定から引く（0分未満にはしない）。
 */
export function predictDestination(
  points: readonly LocationPoint[],
  shelters: readonly ShelterLocation[],
  now: Date,
  params: ForecastParams = FORECAST_PARAMS,
): Destination | undefined {
  const latest = usablePoints(points, now, params).at(-1);
  if (!latest) return undefined;
  const elapsed = Math.max(
    0,
    (now.getTime() - latest.recordedAt.getTime()) / MINUTE_MS,
  );
  if (elapsed > params.maxLatestPointAgeMinutes) return undefined;
  const destination = destinationAtLatestPoint(points, shelters, now, params);
  return (
    destination && {
      ...destination,
      etaMinutes: Math.max(0, destination.etaMinutes - elapsed),
    }
  );
}

/** 最新の点の時点での行き先と、そこからの到着予定 */
function destinationAtLatestPoint(
  points: readonly LocationPoint[],
  shelters: readonly ShelterLocation[],
  now: Date,
  params: ForecastParams,
): Destination | undefined {
  const usable = usablePoints(points, now, params);
  const latest = usable.at(-1);
  if (!latest) return undefined;

  // ⑤-1 避難所の近傍
  const closest = nearest(latest, shelters);
  if (closest && closest.distance <= params.nearbyRadiusMeters) {
    return { shelterId: closest.shelter.id, etaMinutes: 0, method: "nearby" };
  }

  const latestMs = latest.recordedAt.getTime();
  const recentFrom = latestMs - params.windowMinutes * MINUTE_MS;
  const pastFrom = latestMs - params.pausedLookbackMinutes * MINUTE_MS;
  const recentPoints = usable.filter(
    (p) => p.recordedAt.getTime() >= recentFrom,
  );
  const pastPoints = usable.filter((p) => {
    const t = p.recordedAt.getTime();
    return t >= pastFrom && t < recentFrom;
  });
  let recent = analyzeMotion(recentPoints, params);
  if (recent.status === "insufficient") {
    recent = osMotion(latest, params) ?? recent;
  }
  const past = analyzeMotion(pastPoints, params);
  const assumedSpeed = kmhToMps(params.assumedSpeedKmh);

  // ⑤-2 行き先の申告（直近30分以上止まり続けていれば外す）
  const declared =
    latest.declaredShelterId &&
    shelters.find((s) => s.id === latest.declaredShelterId);
  if (declared) {
    if (recent.status === "stationary" && past.status === "stationary") {
      return undefined;
    }
    const speed =
      recent.status === "moving"
        ? clampSpeedMps(recent.speedMps, params)
        : assumedSpeed;
    return {
      shelterId: declared.id,
      etaMinutes: etaMinutes(distanceMeters(latest, declared), speed, params),
      method: "declared",
    };
  }

  // ⑤-3 進行方向からの推定
  if (recent.status === "moving") {
    const target = headingDestination(latest, recent.bearing, shelters, params);
    if (!target) return undefined;
    return {
      shelterId: target.shelter.id,
      etaMinutes: etaMinutes(
        target.distance,
        clampSpeedMps(recent.speedMps, params),
        params,
      ),
      method: recent.source === "os" ? "os_heading" : "heading",
    };
  }

  // ④' 立ち止まり中: 15〜45分前に避難所へ向かって移動していた
  if (past.status === "moving") {
    const target = headingDestination(
      past.origin,
      past.bearing,
      shelters,
      params,
    );
    if (!target) return undefined;
    return {
      shelterId: target.shelter.id,
      etaMinutes: etaMinutes(
        distanceMeters(latest, target.shelter),
        assumedSpeed,
        params,
      ),
      method: "paused",
    };
  }
  return undefined;
}

export type Tracker = {
  userId: string;
  points: readonly LocationPoint[];
};

/** 世帯で位置を送っている未チェックインのメンバーのうち、最新の有効な点を持つ1人 */
export function representativeTracker(
  trackers: readonly Tracker[],
  now: Date,
  params: ForecastParams = FORECAST_PARAMS,
): Tracker | undefined {
  let best: { tracker: Tracker; latest: number } | undefined;
  for (const tracker of trackers) {
    const latest = usablePoints(tracker.points, now, params)
      .at(-1)
      ?.recordedAt.getTime();
    if (latest === undefined) continue;
    if (
      !best ||
      latest > best.latest ||
      (latest === best.latest && tracker.userId < best.tracker.userId)
    ) {
      best = { tracker, latest };
    }
  }
  return best?.tracker;
}

/**
 * 1世帯の行き先と到着予定（⑦）。代表1人の履歴で判定し、180分を超えれば undefined。
 * trackers には未チェックインのメンバーだけを渡す。
 */
export function forecastHousehold(
  trackers: readonly Tracker[],
  shelters: readonly ShelterLocation[],
  now: Date,
  params: ForecastParams = FORECAST_PARAMS,
): Destination | undefined {
  const tracker = representativeTracker(trackers, now, params);
  if (!tracker) return undefined;
  const destination = predictDestination(tracker.points, shelters, now, params);
  if (!destination || destination.etaMinutes > params.maxEtaMinutes) {
    return undefined;
  }
  return destination;
}

/**
 * チェックインした世帯が、着く前にその避難所の予測（180分以内）に入っていたか（was_forecasted）。
 * nearby で一致した場合は、受付で初めて1点だけ送った直後を除くため、
 * その避難所から100mより外の有効な点か、最新の点より5分以上前の有効な点があるときだけ true。
 */
export function wasForecasted(
  trackers: readonly Tracker[],
  shelterId: string,
  shelters: readonly ShelterLocation[],
  now: Date,
  params: ForecastParams = FORECAST_PARAMS,
): boolean {
  const target = shelterId.toLowerCase();
  const destination = forecastHousehold(trackers, shelters, now, params);
  if (destination?.shelterId !== target) return false;
  if (destination.method !== "nearby") return true;

  const tracker = representativeTracker(trackers, now, params);
  const shelter = shelters.find((s) => s.id === target);
  if (!tracker || !shelter) return false;
  const usable = usablePoints(tracker.points, now, params);
  const latest = usable.at(-1);
  if (!latest) return false;
  const before =
    latest.recordedAt.getTime() -
    params.forecastedMinHistoryMinutes * MINUTE_MS;
  return usable.some(
    (p) =>
      distanceMeters(p, shelter) > params.nearbyRadiusMeters ||
      p.recordedAt.getTime() <= before,
  );
}

export type HouseholdEstimate = Destination & {
  /** 予測に数える未チェックインのメンバー */
  memberIds: readonly string[];
};

export type ArrivalCounts = {
  within30Min: number;
  within60Min: number;
  within180Min: number;
  /** 180分以内の人数の判定方法別の内訳 */
  byMethod: Record<ArrivalMethod, number>;
};

export function emptyArrivalCounts(): ArrivalCounts {
  return {
    within30Min: 0,
    within60Min: 0,
    within180Min: 0,
    byMethod: { nearby: 0, declared: 0, heading: 0, os_heading: 0, paused: 0 },
  };
}

/** 世帯ごとの推定を、避難所ごとに累積の時間幅で合計する（180分を超える推定は数えない） */
export function aggregateArrivals(
  estimates: readonly HouseholdEstimate[],
  shelterIds: readonly string[],
  params: ForecastParams = FORECAST_PARAMS,
): Map<string, ArrivalCounts> {
  const result = new Map(shelterIds.map((id) => [id, emptyArrivalCounts()]));
  for (const estimate of estimates) {
    const counts = result.get(estimate.shelterId);
    if (!counts || estimate.etaMinutes > params.maxEtaMinutes) continue;
    const n = estimate.memberIds.length;
    if (estimate.etaMinutes <= 30) counts.within30Min += n;
    if (estimate.etaMinutes <= 60) counts.within60Min += n;
    counts.within180Min += n;
    counts.byMethod[estimate.method] += n;
  }
  return result;
}

export type CoverageSource = "shelter" | "overall" | "default";

export type Coverage = {
  rate: number;
  source: CoverageSource;
  /** カバー率の分母のチェックイン人数（default のときはその避難所の累計チェックイン人数） */
  sampleSize: number;
};

export type CheckinTally = {
  /** activeな災害の累計チェックイン人数（チェックアウト済みを含む） */
  total: number;
  /** そのうち was_forecasted が true の人数 */
  forecasted: number;
};

/** カバー率（docs/arrival-forecast.md「4. カバー率による補正」）。避難所 → 災害全体 → 初期値の順に使う */
export function computeCoverage(
  shelter: CheckinTally,
  overall: CheckinTally,
  params: ForecastParams = FORECAST_PARAMS,
): Coverage {
  const measured = (tally: CheckinTally) =>
    Math.max(tally.forecasted / tally.total, params.coverageMinRate);
  if (shelter.total >= params.coverageMinSampleSize) {
    return {
      rate: measured(shelter),
      source: "shelter",
      sampleSize: shelter.total,
    };
  }
  if (overall.total >= params.coverageMinSampleSize) {
    return {
      rate: measured(overall),
      source: "overall",
      sampleSize: overall.total,
    };
  }
  return {
    rate: params.coverageDefaultRate,
    source: "default",
    sampleSize: shelter.total,
  };
}

/** 補正後の予測人数: observed が 0 なら 0、それ以外は ceil(observed / rate) */
export function correctedCount(observed: number, rate: number): number {
  return observed === 0 ? 0 : ceilCount(observed / rate);
}
