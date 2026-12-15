export type LatLng = { latitude: number; longitude: number };

/** 地球の平均半径（m） */
const EARTH_RADIUS_METERS = 6_371_000;

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * 2点間の球面上の直線距離（m）をハーバーサイン公式で求める。道のりではない。
 * 地球を球とみなすので、楕円体での距離と比べて最大0.5%程度ずれる。
 */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const dLat = toRadians(b.latitude - a.latitude);
  const dLng = toRadians(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.latitude)) *
      Math.cos(toRadians(b.latitude)) *
      Math.sin(dLng / 2) ** 2;
  // 誤差で h が 1 をわずかに超えると asin が NaN になるので抑える
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(Math.min(1, h)));
}

const toDegrees = (radians: number) => (radians * 180) / Math.PI;

/** a から b への方位（真北から時計回りの角度、0以上360未満） */
export function bearingDegrees(a: LatLng, b: LatLng): number {
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const dLng = toRadians(b.longitude - a.longitude);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDegrees(Math.atan2(y, x)) + 360) % 360;
}

/** 2つの方位の差（0〜180度） */
export function angleDifference(a: number, b: number): number {
  const diff = Math.abs((((a - b) % 360) + 360) % 360);
  return diff > 180 ? 360 - diff : diff;
}

/** from から方位 bearing の向きに distance（m）進んだ地点（テストやデモのデータ作りに使う） */
export function destinationPoint(
  from: LatLng,
  bearing: number,
  distance: number,
): LatLng {
  const delta = distance / EARTH_RADIUS_METERS;
  const theta = toRadians(bearing);
  const lat1 = toRadians(from.latitude);
  const lng1 = toRadians(from.longitude);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(delta) +
      Math.cos(lat1) * Math.sin(delta) * Math.cos(theta),
  );
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(theta) * Math.sin(delta) * Math.cos(lat1),
      Math.cos(delta) - Math.sin(lat1) * Math.sin(lat2),
    );
  return { latitude: toDegrees(lat2), longitude: toDegrees(lng2) };
}
