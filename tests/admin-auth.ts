import {
  createDevAdminKeys,
  DEV_ADMIN_CLIENT_ID,
  DEV_ADMIN_ISSUER,
  signDevAdminToken,
} from "../src/lib/dev-admin-jwt.js";

/**
 * テストで管理者APIを呼ぶための JWT（src/lib/dev-admin-jwt.ts）。
 * 読み込んだときにテスト用の鍵を作り、検証の設定（ADMIN_JWKS など）を環境変数に入れる。
 * テストファイルごとに読み込まれるので、鍵もファイルごとに別になる。
 */
const keys = await createDevAdminKeys();

process.env.ADMIN_JWT_ISSUER = DEV_ADMIN_ISSUER;
process.env.ADMIN_JWT_CLIENT_ID = DEV_ADMIN_CLIENT_ID;
process.env.ADMIN_JWKS = JSON.stringify(keys.jwks);
delete process.env.ADMIN_JWKS_URL;
delete process.env.ADMIN_AUTH_MODE;

export function adminToken(
  options: Parameters<typeof signDevAdminToken>[1] = {},
) {
  return signDevAdminToken(keys.privateJwk, options);
}

/** 管理者APIに付けるヘッダー */
export const ADMIN_AUTH = { Authorization: `Bearer ${await adminToken()}` };
