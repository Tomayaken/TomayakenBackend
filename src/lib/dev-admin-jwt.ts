import { exportJWK, generateKeyPair, importJWK, type JWK, SignJWT } from "jose";

/**
 * ローカル開発とテストで使う、管理者の JWT を手元の鍵で作る仕組み（docs/development.md「管理者API」）。
 * Cognito のアクセストークンと同じ形のクレーム（token_use・client_id・username）で署名するので、
 * 本番と同じ検証のコード（src/middleware/admin-auth.ts）を通せる。
 */

/** ローカル開発の既定の発行元とクライアント。本物の Cognito と取り違えないよう、それと分かる値にする */
export const DEV_ADMIN_ISSUER = "http://localhost/dev-admin";
export const DEV_ADMIN_CLIENT_ID = "local-dev";

const ALG = "RS256";
const KID = "dev-admin";

export type DevAdminKeys = {
  privateJwk: JWK;
  /** ADMIN_JWKS に入れる JWKS（公開鍵だけ） */
  jwks: { keys: JWK[] };
};

export async function createDevAdminKeys(): Promise<DevAdminKeys> {
  const { publicKey, privateKey } = await generateKeyPair(ALG, {
    extractable: true,
  });
  const meta = { kid: KID, alg: ALG, use: "sig" };
  return {
    privateJwk: { ...(await exportJWK(privateKey)), ...meta },
    jwks: { keys: [{ ...(await exportJWK(publicKey)), ...meta }] },
  };
}

export async function signDevAdminToken(
  privateJwk: JWK,
  {
    issuer = DEV_ADMIN_ISSUER,
    clientId = DEV_ADMIN_CLIENT_ID,
    username = "dev-admin",
    sub = "00000000-0000-4000-8000-000000000001",
    tokenUse = "access",
    expiresIn = "12h",
  }: {
    issuer?: string;
    clientId?: string;
    username?: string;
    sub?: string;
    tokenUse?: string;
    /** null なら有効期限（exp）を付けない（検証で弾かれることを確かめるテスト用） */
    expiresIn?: string | null;
  } = {},
): Promise<string> {
  const key = await importJWK(privateJwk, ALG);
  const jwt = new SignJWT({
    token_use: tokenUse,
    client_id: clientId,
    username,
  })
    .setProtectedHeader({ alg: ALG, kid: KID })
    .setIssuer(issuer)
    .setSubject(sub)
    .setIssuedAt();
  if (expiresIn !== null) jwt.setExpirationTime(expiresIn);
  return jwt.sign(key);
}
