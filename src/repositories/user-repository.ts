import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Executor } from "../db/client.js";
import { households, users } from "../db/schema.js";

/** API で返す利用者の項目 */
export type UserRow = {
  id: string;
  name: string;
  householdId: string;
};

/** 認証で使う利用者。端末を持つ本人（アプリから登録した利用者）かどうかを含む */
export type AuthUserRow = UserRow & { hasDevice: boolean };

export type Attributes = Pick<
  typeof users.$inferSelect,
  "gender" | "birthYearMonth" | "careNeeds" | "careNeedsOther"
>;

export const attributeColumns = {
  gender: users.gender,
  birthYearMonth: users.birthYearMonth,
  careNeeds: users.careNeeds,
  careNeedsOther: users.careNeedsOther,
};

const userColumns = {
  id: users.id,
  name: users.name,
  householdId: users.householdId,
};

export async function findById(
  db: Executor,
  id: string,
): Promise<AuthUserRow | undefined> {
  const rows = await db
    .select({ ...userColumns, hasDevice: users.hasDevice })
    .from(users)
    .where(eq(users.id, id));
  return rows[0];
}

/** 世帯のメンバーを登録順に返す */
export async function findByHouseholdId(db: Executor, householdId: string) {
  return db
    .select({ ...userColumns, ...attributeColumns, hasDevice: users.hasDevice })
    .from(users)
    .where(eq(users.householdId, householdId))
    .orderBy(asc(users.createdAt), asc(users.id));
}

/** 複数の世帯のメンバーを属性付きで返す */
export async function findByHouseholdIds(db: Executor, householdIds: string[]) {
  if (householdIds.length === 0) return [];
  return db
    .select({ ...userColumns, ...attributeColumns })
    .from(users)
    .where(inArray(users.householdId, householdIds))
    .orderBy(asc(users.createdAt), asc(users.id));
}

export async function lockUser(db: Executor, id: string) {
  const [row] = await db
    .select({
      ...userColumns,
      ...attributeColumns,
      hasDevice: users.hasDevice,
    })
    .from(users)
    .where(eq(users.id, id))
    .for("no key update");
  return row;
}

export async function updateMember(
  db: Executor,
  id: string,
  values: Partial<Attributes> & { name?: string; householdId?: string },
) {
  const [row] = await db
    .update(users)
    .set({ ...values, updatedAt: sql`now()` })
    .where(eq(users.id, id))
    .returning({ ...userColumns, ...attributeColumns });
  if (!row) throw new Error("User update returned no row");
  return row;
}

export async function insertHousehold(db: Executor): Promise<string> {
  const [row] = await db
    .insert(households)
    .values({})
    .returning({ id: households.id });
  if (!row) throw new Error("failed to insert household");
  return row.id;
}

export async function lockHousehold(db: Executor, id: string) {
  await db
    .select({ id: households.id })
    .from(households)
    .where(eq(households.id, id))
    .for("no key update");
}

/** 端末を持たない家族を作る。id はサーバーが生成する */
export async function insertMember(
  db: Executor,
  values: { name: string; householdId: string } & Partial<Attributes>,
) {
  const [row] = await db
    .insert(users)
    .values({ ...values, hasDevice: false })
    .returning({ ...userColumns, ...attributeColumns });
  if (!row) throw new Error("failed to insert user");
  return row;
}

/**
 * アプリから登録した利用者の名前を更新する。
 * いない、または端末を持たない家族の id なら undefined
 */
export async function updateAppUserName(
  db: Executor,
  id: string,
  name: string,
): Promise<UserRow | undefined> {
  const [row] = await db
    .update(users)
    .set({ name })
    .where(and(eq(users.id, id), eq(users.hasDevice, true)))
    .returning(userColumns);
  return row;
}

/**
 * アプリから登録した利用者を作る。同じ id の利用者がすでにいれば（同時に登録された場合も）、
 * 何も変えずに undefined を返す。
 */
export async function insertAppUser(
  db: Executor,
  values: {
    id: string;
    name: string;
    householdId: string;
    deviceTokenHash: string;
  },
): Promise<UserRow | undefined> {
  const [row] = await db
    .insert(users)
    .values({ ...values, hasDevice: true })
    .onConflictDoNothing({ target: users.id })
    .returning(userColumns);
  return row;
}

/** 端末トークンのハッシュから、アプリから登録した利用者を探す（認証で使う） */
export async function findAppUserByDeviceTokenHash(
  db: Executor,
  deviceTokenHash: string,
): Promise<UserRow | undefined> {
  const [row] = await db
    .select(userColumns)
    .from(users)
    .where(
      and(
        eq(users.deviceTokenHash, deviceTokenHash),
        eq(users.hasDevice, true),
      ),
    );
  return row;
}

/** 利用者の端末トークンのハッシュを読む（名前の更新のときに本人かを確かめる） */
export async function findDeviceTokenHash(
  db: Executor,
  id: string,
): Promise<{ hasDevice: boolean; deviceTokenHash: string | null } | undefined> {
  const [row] = await db
    .select({
      hasDevice: users.hasDevice,
      deviceTokenHash: users.deviceTokenHash,
    })
    .from(users)
    .where(eq(users.id, id));
  return row;
}
