import { type Executor, getDb } from "../db/client.js";
import { AppError } from "../errors/app-error.js";
import {
  deviceTokenMatches,
  generateDeviceToken,
  hashDeviceToken,
} from "../lib/device-token.js";
import { findActiveByUsers } from "../repositories/checkin-repository.js";
import type { UserRow } from "../repositories/user-repository.js";
import * as userRepository from "../repositories/user-repository.js";
import { attributePatch, withAgeGroup } from "./member-attributes.js";

export type User = UserRow;

/**
 * アプリが生成したIDで利用者を登録する。新規のときは、その利用者だけの世帯を作り、
 * 端末トークンを作って deviceToken で返す（返すのはこのときだけ）。
 * すでにいれば、deviceToken（そのIDの端末トークン）で本人と確かめてから、名前と属性を更新する。
 */
export async function putUser(
  id: string,
  name: string,
  attributes: Partial<userRepository.Attributes> = {},
  deviceToken?: string,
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

    const current = await userRepository.findDeviceTokenHash(tx, id);
    if (current) {
      if (!current.hasDevice) {
        // 端末を持たない家族のID。アプリの利用者として登録・改名させない
        throw new AppError(
          "FORBIDDEN",
          "This ID belongs to a household member without a device.",
        );
      }
      if (
        !deviceToken ||
        !current.deviceTokenHash ||
        !deviceTokenMatches(deviceToken, current.deviceTokenHash)
      ) {
        throw new AppError(
          "UNAUTHORIZED",
          "This user is already registered. Send the device token returned at registration.",
        );
      }
      await userRepository.updateAppUserName(tx, id, name);
      return { user: await save() };
    }

    const householdId = await userRepository.insertHousehold(tx);
    const newToken = generateDeviceToken();
    const user = await userRepository.insertAppUser(tx, {
      id,
      name,
      householdId,
      deviceTokenHash: hashDeviceToken(newToken),
    });
    if (!user) {
      // 同じIDで同時に登録され、先を越された。先に登録した側だけが端末トークンを持つ
      // （投げるとトランザクションごと取り消され、作った世帯も残らない）
      throw new AppError(
        "UNAUTHORIZED",
        "This user is already registered. Send the device token returned at registration.",
      );
    }
    return { user: await save(), deviceToken: newToken };
  });
}

/**
 * 端末トークンの持ち主（アプリから登録した、端末を持つ本人）を返す。
 * 該当する利用者がいなければ undefined（認証で使う）
 */
export async function findAppUserByDeviceToken(
  deviceToken: string,
): Promise<User | undefined> {
  return userRepository.findAppUserByDeviceTokenHash(
    getDb(),
    hashDeviceToken(deviceToken),
  );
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
