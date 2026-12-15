/**
 * ローカル開発用に、管理者APIを呼ぶための JWT を作る（docs/development.md「管理者API」）。
 *
 *   npm run admin:token
 *
 * 初回は鍵を作って .dev/admin-key.json（コミットしない）に保存し、
 * .env に書く値（ADMIN_JWT_ISSUER・ADMIN_JWT_CLIENT_ID・ADMIN_JWKS）を表示する。
 * 毎回、12 時間有効のトークンを表示する。staging と本番では使えない（Cognito でログインする）。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  createDevAdminKeys,
  DEV_ADMIN_CLIENT_ID,
  DEV_ADMIN_ISSUER,
  type DevAdminKeys,
  signDevAdminToken,
} from "../lib/dev-admin-jwt.js";

const KEY_FILE = ".dev/admin-key.json";

async function loadOrCreateKeys(): Promise<{
  keys: DevAdminKeys;
  created: boolean;
}> {
  try {
    return {
      keys: JSON.parse(await readFile(KEY_FILE, "utf8")),
      created: false,
    };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const keys = await createDevAdminKeys();
  await mkdir(dirname(KEY_FILE), { recursive: true });
  await writeFile(KEY_FILE, JSON.stringify(keys, null, 2), { mode: 0o600 });
  return { keys, created: true };
}

const { keys, created } = await loadOrCreateKeys();
if (created) {
  console.error(`鍵を作って ${KEY_FILE} に保存しました。`);
}
console.error("\n.env に次の 3 行を書いてください（書いてあれば不要です）:\n");
console.error(`ADMIN_JWT_ISSUER=${DEV_ADMIN_ISSUER}`);
console.error(`ADMIN_JWT_CLIENT_ID=${DEV_ADMIN_CLIENT_ID}`);
console.error(`ADMIN_JWKS='${JSON.stringify(keys.jwks)}'`);
console.error(
  "\nトークン（12 時間有効。Authorization: Bearer <トークン> で送る）:\n",
);
// トークンだけを標準出力に出す（TOKEN=$(npm run -s admin:token) で受け取れる）
console.log(await signDevAdminToken(keys.privateJwk));
