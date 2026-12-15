import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Executor } from "../db/client.js";
import {
  type CHECKIN_REGISTERED_BY,
  checkins,
  disasters,
  shelters,
  users,
} from "../db/schema.js";
import { type Attributes, attributeColumns } from "./user-repository.js";

const checkinFields = {
  id: checkins.id,
  userId: checkins.userId,
  shelterId: checkins.shelterId,
  disasterId: checkins.disasterId,
  checkedInAt: checkins.checkedInAt,
  checkedOutAt: checkins.checkedOutAt,
};

export type CheckinRow = {
  id: string;
  userId: string;
  shelterId: string;
  disasterId: string;
  checkedInAt: Date;
  checkedOutAt: Date | null;
};

export type ShelterCheckinRow = {
  id: string;
  user: { id: string; name: string; householdId: string } & Attributes;
  checkedInAt: Date;
  checkedOutAt: Date | null;
};

/**
 * 避難所の、activeな災害に紐づくチェックインを利用者付きで返す（到着順）。
 * activeOnly なら滞在中（チェックアウトしていない）のものだけ。
 * activeな災害がなければ空になる。
 */
export async function findByShelterInActiveDisaster(
  db: Executor,
  shelterId: string,
  { activeOnly }: { activeOnly: boolean },
): Promise<ShelterCheckinRow[]> {
  const conditions: SQL[] = [eq(checkins.shelterId, shelterId)];
  if (activeOnly) {
    conditions.push(isNull(checkins.checkedOutAt));
  }
  return db
    .select({
      id: checkins.id,
      user: {
        id: users.id,
        name: users.name,
        householdId: users.householdId,
        ...attributeColumns,
      },
      checkedInAt: checkins.checkedInAt,
      checkedOutAt: checkins.checkedOutAt,
    })
    .from(checkins)
    .innerJoin(users, eq(users.id, checkins.userId))
    .innerJoin(
      disasters,
      and(
        eq(disasters.id, checkins.disasterId),
        eq(disasters.status, "active"),
      ),
    )
    .where(and(...conditions))
    .orderBy(asc(checkins.checkedInAt), asc(checkins.id));
}

export function findActiveByUsers(
  db: Executor,
  userIds: string[],
  lock?: "update",
) {
  const query = db
    .select({ ...checkinFields, shelterName: shelters.name })
    .from(checkins)
    .innerJoin(shelters, eq(shelters.id, checkins.shelterId))
    .where(
      and(inArray(checkins.userId, userIds), isNull(checkins.checkedOutAt)),
    );
  return lock ? query.for(lock, { of: checkins }) : query;
}

/** 利用者アプリからのチェックイン。滞在中のチェックインがすでにあれば作らずに undefined */
export async function insertIfAbsent(
  db: Executor,
  values: Pick<CheckinRow, "userId" | "shelterId" | "disasterId"> & {
    wasForecasted?: boolean;
  },
) {
  const [row] = await db
    .insert(checkins)
    .values({ ...values, checkedInAt: new Date(), registeredBy: "user" })
    .onConflictDoNothing({
      target: checkins.userId,
      where: isNull(checkins.checkedOutAt),
    })
    .returning(checkinFields);
  return row;
}

/**
 * 管理画面の受付で登録したチェックイン（registered_by = 'admin'）を作る。
 * 代理チェックインで作ったばかりの利用者に使うので、滞在中の重複は起きない
 */
export async function insertByAdmin(
  db: Executor,
  values: Pick<
    CheckinRow,
    "userId" | "shelterId" | "disasterId" | "checkedInAt"
  >,
): Promise<CheckinRow> {
  const [row] = await db
    .insert(checkins)
    .values({ ...values, registeredBy: "admin" })
    .returning(checkinFields);
  if (!row) throw new Error("Check-in insert returned no row");
  return row;
}

export async function findById(
  db: Executor,
  id: string,
): Promise<CheckinRow | undefined> {
  const [row] = await db
    .select(checkinFields)
    .from(checkins)
    .where(eq(checkins.id, id));
  return row;
}

/**
 * 災害の累計チェックイン人数（チェックアウト済みを含む）と、
 * そのうち到着予測に入っていた人数を避難所ごとに返す（カバー率の算出に使う）
 */
export async function tallyByShelter(
  db: Executor,
  disasterId: string,
): Promise<{ shelterId: string; total: number; forecasted: number }[]> {
  return db
    .select({
      shelterId: checkins.shelterId,
      total: count(),
      forecasted: count(sql`case when ${checkins.wasForecasted} then 1 end`),
    })
    .from(checkins)
    .where(eq(checkins.disasterId, disasterId))
    .groupBy(checkins.shelterId);
}

export type StayerRow = {
  shelterId: string;
  registeredBy: (typeof CHECKIN_REGISTERED_BY)[number];
} & Pick<Attributes, "gender" | "birthYearMonth" | "careNeeds">;

/** 災害で滞在中（チェックアウトしていない）の人を属性付きで返す */
export async function findStayersInDisaster(
  db: Executor,
  disasterId: string,
): Promise<StayerRow[]> {
  return db
    .select({
      shelterId: checkins.shelterId,
      registeredBy: checkins.registeredBy,
      gender: users.gender,
      birthYearMonth: users.birthYearMonth,
      careNeeds: users.careNeeds,
    })
    .from(checkins)
    .innerJoin(users, eq(users.id, checkins.userId))
    .where(
      and(eq(checkins.disasterId, disasterId), isNull(checkins.checkedOutAt)),
    );
}

/**
 * 滞在中のチェックインをチェックアウトする。
 * チェックアウト済み・存在しない場合は undefined（同時に呼ばれても更新は1回だけ）。
 */
export async function markCheckedOut(
  db: Executor,
  id: string,
  at: Date,
): Promise<CheckinRow | undefined> {
  const [row] = await db
    .update(checkins)
    .set({ checkedOutAt: at })
    .where(and(eq(checkins.id, id), isNull(checkins.checkedOutAt)))
    .returning(checkinFields);
  return row;
}
