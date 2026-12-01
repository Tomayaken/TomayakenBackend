import { app } from "./app.js";
import { createDb, runWithDb } from "./db/client.js";

/** wrangler.jsonc で設定するバインディング */
type Env = {
  // Neon への接続を中継する Hyperdrive
  HYPERDRIVE: { connectionString: string };
};

type WorkerContext = {
  waitUntil(promise: Promise<unknown>): void;
};

/**
 * Cloudflare Workers 用のエントリポイント（staging）。
 * Workers ではリクエストをまたいで接続を使い回せないので、
 * リクエストごとにDBを作り、レスポンスを返したあとで閉じる。
 * 接続の使い回しは Hyperdrive が受け持つ。
 */
export default {
  async fetch(request: Request, env: Env, ctx: WorkerContext) {
    const { db, pool } = createDb(env.HYPERDRIVE.connectionString, 1);
    try {
      return await runWithDb(db, () => app.fetch(request, env));
    } finally {
      ctx.waitUntil(pool.end());
    }
  },
};
