import type { Admin } from "./middleware/admin-auth.js";
import type { UserRow } from "./repositories/user-repository.js";

export type AppEnv = {
  Variables: {
    // admin-auth が設定する、管理者APIを呼んだ運営者
    admin: Admin;
    // 本番（Lambda）で、API Gateway の JWT オーソライザーが検証済みのクレーム（src/lambda.ts が設定する）
    verifiedAdminClaims?: Record<string, unknown>;
    // user-auth が設定する、リクエストした利用者のID
    userId: string;
    // user-auth がDBから読んだ利用者（サービスで読み直さずに使う）
    user: UserRow;
  };
};
