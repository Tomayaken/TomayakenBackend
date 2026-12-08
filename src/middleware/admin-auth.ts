import { createMiddleware } from "hono/factory";
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  type JWTPayload,
  type JWTVerifyGetKey,
  jwtVerify,
} from "jose";
import { AppError } from "../errors/app-error.js";
import { bearerToken } from "../lib/bearer-token.js";
import type { AppEnv } from "../types.js";

/** 管理者として認証された運営者 */
export type Admin = {
  /** Cognito のユーザーの ID（sub） */
  sub: string;
  /** Cognito のユーザー名 */
  username: string;
};

/**
 * 管理者APIの認証（docs/architecture.md「認証方針」）。
 * 運営者は Cognito のユーザープールでログインし、アクセストークン（JWT）を
 * `Authorization: Bearer <token>` で送る。認証できたら `c.var.admin` に運営者を入れる。
 *
 * JWT を検証する場所は ADMIN_AUTH_MODE で決まる。
 * - `apigw`（本番の Lambda）: API Gateway の JWT オーソライザーが署名・発行元・有効期限・
 *   クライアントを検証し、通ったものだけを Lambda に渡す。Lambda は外に出られず、
 *   Cognito の公開鍵（JWKS）を取りに行けないため。ここでは検証済みのクレーム
 *   （`c.var.verifiedAdminClaims`。src/lambda.ts が入れる）を読むだけ
 * - それ以外（staging・ローカル・テスト）: ここで JWT を検証する。公開鍵は
 *   ADMIN_JWKS_URL（Cognito の JWKS の URL）か ADMIN_JWKS（JWKS の JSON）から読む
 */
export const adminAuth = createMiddleware<AppEnv>(async (c, next) => {
  const claims =
    process.env.ADMIN_AUTH_MODE === "apigw"
      ? verifiedClaims(c.var.verifiedAdminClaims)
      : await verifyBearer(c.req.header("Authorization"));
  c.set("admin", toAdmin(claims));
  await next();
});

function unauthorized(message = "Invalid admin token."): never {
  throw new AppError("UNAUTHORIZED", message);
}

/**
 * Cognito のアクセストークンのクレームを運営者にする。
 * ID トークンも同じクライアントの JWT なので API Gateway の検証を通るが、
 * API の認可にはアクセストークンだけを使う（token_use で見分ける）
 */
function toAdmin(claims: Record<string, unknown>): Admin {
  if (claims.token_use !== "access") {
    unauthorized("An access token is required.");
  }
  const { sub, username } = claims;
  if (typeof sub !== "string" || typeof username !== "string") {
    unauthorized();
  }
  return { sub, username };
}

function verifiedClaims(
  claims: Record<string, unknown> | undefined,
): Record<string, unknown> {
  // オーソライザーを付け忘れたルートから来たときも、通さない
  if (!claims) unauthorized("The request was not authorized by API Gateway.");
  return claims;
}

/**
 * 環境変数から検証の設定を作る。公開鍵の取得（fetch）を伴うオブジェクトは、
 * Workers でリクエストをまたいで使い回せないので、リクエストごとに作る（AGENTS.md）
 */
function verifierConfig() {
  const issuer = process.env.ADMIN_JWT_ISSUER;
  const clientId = process.env.ADMIN_JWT_CLIENT_ID;
  const jwksUrl = process.env.ADMIN_JWKS_URL;
  const jwks = process.env.ADMIN_JWKS;
  if (!issuer || !clientId || !(jwksUrl || jwks)) {
    throw new AppError(
      "INTERNAL_ERROR",
      "Admin auth is not configured (ADMIN_JWT_ISSUER, ADMIN_JWT_CLIENT_ID and ADMIN_JWKS_URL or ADMIN_JWKS).",
    );
  }
  const keys: JWTVerifyGetKey = jwksUrl
    ? createRemoteJWKSet(new URL(jwksUrl))
    : createLocalJWKSet(JSON.parse(jwks as string));
  return { issuer, clientId, keys };
}

async function verifyBearer(header: string | undefined): Promise<JWTPayload> {
  const { issuer, clientId, keys } = verifierConfig();
  const token = bearerToken(header);
  if (!token) unauthorized("Authorization header is missing or invalid.");
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, keys, {
      issuer,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    }));
  } catch {
    unauthorized();
  }
  // Cognito のアクセストークンには aud がなく、client_id にクライアントが入る
  if (payload.client_id !== clientId) unauthorized();
  return payload;
}
