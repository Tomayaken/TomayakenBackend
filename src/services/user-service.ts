import { type Executor, getDb } from "../db/client.js";
import { AppError } from "../errors/app-error.js";
import { findActiveByUsers } from "../repositories/checkin-repository.js";
import type { AuthUserRow, UserRow } from "../repositories/user-repository.js";
import * as userRepository from "../repositories/user-repository.js";
import { attributePatch, withAgeGroup } from "./member-attributes.js";

export type User = UserRow;

/**
 * アプリが生成したIDで利用者を登録する。すでにいれば名前だけを更新する（冪等）。
 * 新規のときは、その利用者だけの世帯も作る。
 */
export async function putUser(
  id: string,
  name: string,
  attributes: Partial<userRepository.Attributes> = {},
) {
  const now = new Date();
  return getDb().transaction(async (tx) => {
    const save = async () => {
      const current = await userRepository.lockUser(tx, id);
      const row = await userRepository.updateMember(
        tx,
        id,
        attributePatch(current, attributes),
      );
      return withAgeGroup(row, now);
    };
    // 2回目以降（名前の更新）がほとんどなので、まず更新を試す
    const updated = await userRepository.updateAppUserName(tx, id, name);
    if (updated) return save();

    // 新規。同じIDで同時に登録された場合に備えて upsert にし、
    // 先を越されていた（世帯が違う）ときは、使わなかった世帯を消す
    const newHouseholdId = await userRepository.insertHousehold(tx);
    const user = await userRepository.upsertAppUser(tx, {
      id,
      name,
      householdId: newHouseholdId,
    });
    if (!user) {
      // 端末を持たない家族のID。アプリの利用者として登録・改名させない
      // （投げるとトランザクションごと取り消され、作った世帯も残らない）
      throw new AppError(
        "FORBIDDEN",
        "This ID belongs to a household member without a device.",
      );
    }
    if (user.householdId !== newHouseholdId) {
      await userRepository.deleteHousehold(tx, newHouseholdId);
    }
    return save();
  });
}

/**
 * X-User-Id として使える利用者（アプリから登録した、端末を持つ本人）を返す。
 * いない、または端末を持たない家族なら undefined（認証で使う）
 */
export async function findAppUser(id: string): Promise<User | undefined> {
  const row: AuthUserRow | undefined = await userRepository.findById(
    getDb(),
    id,
  );
  if (!row?.hasDevice) return undefined;
  return { id: row.id, name: row.name, householdId: row.householdId };
}

/** user は userAuth が読んだ、リクエストした利用者 */
export async function getHousehold(user: User, db: Executor = getDb()) {
  const now = new Date();
  const members = await userRepository.findByHouseholdId(db, user.householdId);
  return {
    id: user.householdId,
    members: members.map(({ householdId, ...member }) =>
      withAgeGroup(member, now),
    ),
  };
}

/** 端末を持たない家族を、リクエストした利用者と同じ世帯に追加する */
export async function addHouseholdMember(
  user: User,
  name: string,
  attributes: Partial<userRepository.Attributes> = {},
) {
  const now = new Date();
  const member = await userRepository.insertMember(getDb(), {
    name,
    householdId: user.householdId,
    ...attributePatch(undefined, attributes),
  });
  return withAgeGroup(member, now);
}

async function lockMember(db: Executor, user: User, memberId: string) {
  const member = await userRepository.lockUser(db, memberId);
  if (!member) throw new AppError("USER_NOT_FOUND");
  if (member.householdId !== user.householdId) throw new AppError("FORBIDDEN");
  return member;
}

export function updateHouseholdMember(
  user: User,
  memberId: string,
  {
    name,
    ...attributes
  }: Partial<userRepository.Attributes> & { name?: string },
) {
  const now = new Date();
  return getDb().transaction(async (tx) => {
    const member = await lockMember(tx, user, memberId);
    const updated = await userRepository.updateMember(tx, member.id, {
      name,
      ...attributePatch(member, attributes),
    });
    return withAgeGroup(updated, now);
  });
}

export function removeHouseholdMember(user: User, memberId: string) {
  return getDb().transaction(async (tx) => {
    await userRepository.lockHousehold(tx, user.householdId);
    const member = await lockMember(tx, user, memberId);
    if (member.hasDevice || member.id === user.id)
      throw new AppError("FORBIDDEN");
    if ((await findActiveByUsers(tx, [member.id])).length > 0) {
      throw new AppError("MEMBER_CHECKED_IN");
    }
    const householdId = await userRepository.insertHousehold(tx);
    await userRepository.updateMember(tx, member.id, { householdId });
    return getHousehold(user, tx);
  });
}
