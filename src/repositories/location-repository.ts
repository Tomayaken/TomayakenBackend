import { and, asc, eq, gte, inArray, lt } from "drizzle-orm";
import type { Executor } from "../db/client.js";
import { userLocationPoints, users } from "../db/schema.js";

export type LocationPointRow = {
  userId: string;
  householdId: string;
  declaredShelterId: string | null;
  latitude: number;
  longitude: number;
  accuracy: number;
  speed: number | null;
  heading: number | null;
  recordedAt: Date;
};

export type NewLocationPoint = Omit<LocationPointRow, "householdId">;

export async function insertPoints(db: Executor, rows: NewLocationPoint[]) {
  if (rows.length === 0) return;
  await db.insert(userLocationPoints).values(rows);
}

/** 利用者の、cutoff より前に測位した点を削除する */
export async function deleteOlderThan(
  db: Executor,
  userId: string,
  cutoff: Date,
) {
  await db
    .delete(userLocationPoints)
    .where(
      and(
        eq(userLocationPoints.userId, userId),
        lt(userLocationPoints.recordedAt, cutoff),
      ),
    );
}

/** 利用者の点をすべて削除する（チェックイン時） */
export async function deleteByUsers(db: Executor, userIds: string[]) {
  if (userIds.length === 0) return;
  await db
    .delete(userLocationPoints)
    .where(inArray(userLocationPoints.userId, userIds));
}

/** すべての点を削除する（災害の終了時） */
export async function deleteAll(db: Executor) {
  await db.delete(userLocationPoints);
}

/**
 * since 以降に測位した点を、利用者の世帯付きで時刻順に返す。
 * userIds を渡したときはその利用者の点だけ。
 */
export async function findSince(
  db: Executor,
  since: Date,
  userIds?: string[],
): Promise<LocationPointRow[]> {
  if (userIds?.length === 0) return [];
  const conditions = [gte(userLocationPoints.recordedAt, since)];
  if (userIds) conditions.push(inArray(userLocationPoints.userId, userIds));
  return db
    .select({
      userId: userLocationPoints.userId,
      householdId: users.householdId,
      declaredShelterId: userLocationPoints.declaredShelterId,
      latitude: userLocationPoints.latitude,
      longitude: userLocationPoints.longitude,
      accuracy: userLocationPoints.accuracy,
      speed: userLocationPoints.speed,
      heading: userLocationPoints.heading,
      recordedAt: userLocationPoints.recordedAt,
    })
    .from(userLocationPoints)
    .innerJoin(users, eq(users.id, userLocationPoints.userId))
    .where(and(...conditions))
    .orderBy(asc(userLocationPoints.recordedAt), asc(userLocationPoints.id));
}
