import { AsyncLocalStorage } from "node:async_hooks";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

export type Db = ReturnType<typeof createDb>["db"];

/** トランザクションの中で渡されるDB */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Repository が受け取るDB。トランザクションの中からも外からも呼べるようにする */
export type Executor = Db | Tx;

let shared: ReturnType<typeof createDb> | undefined;

const requestDb = new AsyncLocalStorage<Db>();

/**
 * アプリ全体で使い回すDB。最初に呼ばれたときに接続する
 * （import しただけでは接続しないので、DBを使わないテストでも app を読み込める）。
 * runWithDb() の中では、そこで渡したDBを返す。
 */
export function getDb(): Db {
  const db = requestDb.getStore();
  if (db) {
    return db;
  }
  shared ??= createDb();
  return shared.db;
}

/**
 * fn の中の getDb() が db を返すようにする。
 * Cloudflare Workers では、リクエストをまたいで接続を使い回せないので、
 * リクエストごとに作ったDBをこれで渡す（src/worker.ts）。
 */
export function runWithDb<T>(db: Db, fn: () => T): T {
  return requestDb.run(db, fn);
}

/** getDb() の接続を閉じる。テストの後片付けやスクリプトの終了時に使う */
export async function closeDb() {
  await shared?.pool.end();
  shared = undefined;
}

export function createDb(
  databaseUrl = process.env.DATABASE_URL,
  // Lambdaでは1にする（docs/infrastructure.md「DB接続」）
  max = Number(process.env.DB_POOL_MAX ?? 10),
) {
  const pool = new pg.Pool({
    ...(process.env.DB_IAM_AUTH === "true"
      ? iamAuthConfig()
      : { connectionString: requireDatabaseUrl(databaseUrl) }),
    max,
  });
  const db = drizzle(pool, { schema });
  return { db, pool };
}

function requireDatabaseUrl(databaseUrl: string | undefined) {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not set");
  }
  return databaseUrl;
}

/**
 * 本番の API の Lambda で使う、RDS の IAM 認証の接続設定（docs/infrastructure.md「DB接続」）。
 * パスワードの代わりに、Lambda の IAM ロールで署名した 15 分有効のトークンを使う。
 * トークンは手元で署名して作るだけで AWS への通信はないので、外に出られない VPC の中でも作れる。
 * pg は新しく接続するたびに password を呼ぶので、接続ごとに新しいトークンになる。
 */
function iamAuthConfig(): pg.PoolConfig {
  const env = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  const host = env("DB_HOST");
  const port = Number(env("DB_PORT"));
  const user = env("DB_USER");
  return {
    host,
    port,
    user,
    database: env("DB_NAME"),
    password: async () => {
      const { Signer } = await import("@aws-sdk/rds-signer");
      return new Signer({
        hostname: host,
        port,
        username: user,
      }).getAuthToken();
    },
    // IAM 認証は SSL が必須。VPC 内の通信なので証明書の検証は省く
    ssl: { rejectUnauthorized: false },
  };
}
