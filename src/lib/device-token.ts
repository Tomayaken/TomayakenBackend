import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * 利用者APIの認証に使う端末トークン（docs/architecture.md「認証方針」）。
 * 利用者を登録したときにサーバーが作ってアプリに1回だけ返し、アプリは端末に保存して
 * `Authorization: Bearer <token>` で送る。サーバーには SHA-256 だけを残す。
 *
 * 32 バイトの乱数なので、パスワードのような遅いハッシュ（bcrypt など）は要らない。
 * 総当たりでは当てられず、DB が漏れてもハッシュからトークンは戻せない。
 */
export function generateDeviceToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashDeviceToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** token のハッシュが hash と同じか（比べる時間から一致した長さが分からないようにする） */
export function deviceTokenMatches(token: string, hash: string): boolean {
  const a = Buffer.from(hashDeviceToken(token));
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}
