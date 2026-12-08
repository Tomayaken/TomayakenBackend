import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDb, type Db, getDb } from "./db/client.js";
import { seed } from "./db/seed.js";

/**
 * 本番のマイグレーションと seed を流す Lambda のエントリ（docs/infrastructure.md「運用」）。
 * RDS は VPC の外から接続できないので、開発PCの drizzle-kit ではなく、VPC 内のこの Lambda から流す。
 *
 * 呼び出し: aws lambda invoke --function-name <MigrateFunctionName> --payload '{}' out.json
 * seed を飛ばすときは --payload '{"seed": false}'（CLI v2 では --cli-binary-format raw-in-base64-out も付ける）
 */

export type MigrateEvent = {
  /** seed も流すか（既定は true）。seed は何度流しても同じ結果になる */
  seed?: boolean;
};

/**
 * マイグレーションの SQL の置き場所。
 * Lambda では、CDK がバンドルの隣（migrations/）にコピーする。
 * ローカルでこのファイルを直接動かすときは src/db/migrations を使う。
 */
function migrationsFolder() {
  if (process.env.MIGRATIONS_DIR) return process.env.MIGRATIONS_DIR;
  return join(dirname(fileURLToPath(import.meta.url)), "db", "migrations");
}

/**
 * API の Lambda が使う DB ユーザーを用意する（docs/infrastructure.md「DB接続」）。
 * パスワードは持たせず、IAM 認証（rds_iam）だけで入れるようにする。
 * 権限は表の読み書きだけで、表を作ったり消したりはできない。
 * マイグレーションで表が増えても届くよう、毎回付け直す（何度流しても同じ結果になる）。
 */
async function grantAppUser(db: Db, appUser: string) {
  // DO ブロックの中ではバインド変数を使えず、名前を SQL に直接埋め込むので、形を限る
  if (!/^[a-z_][a-z0-9_]*$/.test(appUser)) {
    throw new Error(`DB_APP_USER is invalid: ${appUser}`);
  }
  const user = sql.identifier(appUser);
  await db.execute(
    sql.raw(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${appUser}') THEN
          CREATE ROLE "${appUser}" LOGIN;
        END IF;
      END $$
    `),
  );
  await db.execute(sql`GRANT rds_iam TO ${user}`);
  await db.execute(sql`GRANT USAGE ON SCHEMA public TO ${user}`);
  await db.execute(
    sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${user}`,
  );
  await db.execute(
    sql`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${user}`,
  );
}

export async function handler(event: MigrateEvent = {}) {
  const db = getDb();
  try {
    await migrate(db, { migrationsFolder: migrationsFolder() });
    const appUser = process.env.DB_APP_USER;
    if (appUser) await grantAppUser(db, appUser);
    const seeded = event.seed !== false;
    if (seeded) await seed(db);
    console.log(`migrate: done (seed: ${seeded})`);
    return { migrated: true, seeded };
  } finally {
    // Lambda は実行環境を使い回すので、次の呼び出しで新しく接続し直せるよう閉じる
    await closeDb();
  }
}
