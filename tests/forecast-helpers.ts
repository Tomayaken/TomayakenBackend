import type { LocationPoint } from "../src/lib/arrival-forecast.js";
import { destinationPoint, type LatLng } from "../src/lib/geo.js";

/** 予測の計算に使う「現在時刻」 */
export const NOW = new Date("2026-11-03T04:30:00.000Z");

export const minutesAgo = (minutes: number, now = NOW) =>
  new Date(now.getTime() - minutes * 60_000);

/**
 * 一定の向き・速さで進み、toAgo 分前に end に着く位置の履歴を作る（every 分おき）。
 * speedKmh を 0 にすると end で止まっている人になる。
 */
export function track(options: {
  end: LatLng;
  bearing?: number;
  speedKmh?: number;
  fromAgo: number;
  toAgo?: number;
  every?: number;
  accuracy?: number;
  declaredShelterId?: string | null;
  now?: Date;
}): LocationPoint[] {
  const {
    end,
    bearing = 0,
    speedKmh = 0,
    fromAgo,
    toAgo = 0,
    every = 2,
    accuracy = 15,
    declaredShelterId = null,
    now = NOW,
  } = options;
  const points: LocationPoint[] = [];
  for (let m = fromAgo; m >= toAgo; m -= every) {
    const back = (speedKmh / 3.6) * (m - toAgo) * 60;
    const position = destinationPoint(end, (bearing + 180) % 360, back);
    points.push({
      ...position,
      accuracy,
      speed: null,
      heading: null,
      recordedAt: minutesAgo(m, now),
      declaredShelterId,
    });
  }
  return points;
}
