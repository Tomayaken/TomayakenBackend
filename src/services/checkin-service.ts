import { getDb } from "../db/client.js";
import { AppError } from "../errors/app-error.js";
import * as checkinRepository from "../repositories/checkin-repository.js";
import * as disasterRepository from "../repositories/disaster-repository.js";
import * as locationRepository from "../repositories/location-repository.js";
import * as shelterRepository from "../repositories/shelter-repository.js";
import * as userRepository from "../repositories/user-repository.js";
import * as forecastService from "./forecast-service.js";
import { attributePatch, withAgeGroup } from "./member-attributes.js";

/** 日時を API の形式（ISO 文字列）にする。チェックインを返す関数はすべてこれを通す */
function toCheckin<T extends { checkedInAt: Date; checkedOutAt: Date | null }>(
  row: T,
) {
  return {
    ...row,
    checkedInAt: row.checkedInAt.toISOString(),
    checkedOutAt: row.checkedOutAt?.toISOString() ?? null,
  };
}

/**
 * 管理画面の避難者一覧。activeな災害のチェックインだけを返す。
 * activeな災害がなければ空の一覧を返す（エラーにはしない）。
 */
export async function listShelterCheckins(
  shelterId: string,
  { activeOnly }: { activeOnly: boolean },
) {
  const now = new Date();
  const db = getDb();
  if (!(await shelterRepository.existsById(db, shelterId))) {
    throw new AppError("SHELTER_NOT_FOUND");
  }
  const rows = await checkinRepository.findByShelterInActiveDisaster(
    db,
    shelterId,
    { activeOnly },
  );
  return rows.map((row) => ({
    ...toCheckin(row),
    user: withAgeGroup(row.user, now),
  }));
}

export async function getOccupantSummary(shelterId: string) {
  const rows = await listShelterCheckins(shelterId, { activeOnly: true });
  const summary = {
    total: rows.length,
    byAgeGroup: { infant: 0, child: 0, adult: 0, elderly: 0, unknown: 0 },
    byGender: { male: 0, female: 0, other: 0, unanswered: 0, unknown: 0 },
    byCareNeed: {
      mobility: 0,
      nursing_care: 0,
      pregnancy: 0,
      food_allergy: 0,
      medical: 0,
      visual: 0,
      hearing: 0,
      other: 0,
    },
    withCareNeeds: 0,
    careNeedsUnknown: 0,
  };
  for (const { user } of rows) {
    summary.byAgeGroup[user.ageGroup ?? "unknown"]++;
    summary.byGender[user.gender ?? "unknown"]++;
    if (user.careNeeds === null) summary.careNeedsUnknown++;
    else if (user.careNeeds.length > 0) {
      summary.withCareNeeds++;
      for (const need of user.careNeeds) summary.byCareNeed[need]++;
    }
  }
  return summary;
}

/**
 * 代理チェックインで名前を省略した人の名前。users.name は NOT NULL なので、この値を入れる。
 * docs/api.md・OpenAPI（src/schemas/checkin.ts）にも同じ値を書いている
 */
export const UNNAMED_MEMBER_NAME = "名前未入力";

export type ProxyCheckinMember = Partial<userRepository.Attributes> & {
  name?: string | null;
};

/**
 * 管理画面の受付での代理チェックイン。一緒に来たグループで新しい世帯を1つ作り、
 * メンバーごとに端末を持たない利用者とチェックイン（registered_by = 'admin'）を作る。
 * 全員分を1トランザクションで処理する。
 */
export async function proxyCheckIn(
  shelterId: string,
  members: ProxyCheckinMember[],
) {
  const now = new Date();
  // 属性の組み合わせの検証は、DBにつなぐ前に済ませる
  const values = members.map(({ name, ...attributes }) => ({
    name: name?.trim() || UNNAMED_MEMBER_NAME,
    ...attributePatch(undefined, attributes),
  }));
  return getDb().transaction(async (tx) => {
    if (!(await shelterRepository.existsById(tx, shelterId))) {
      throw new AppError("SHELTER_NOT_FOUND");
    }
    // 災害の終了と競合しないよう、active な災害の行を FOR SHARE で読む
    // （docs/database.md「災害の終了」）
    const disaster = await disasterRepository.findActive(tx, "share");
    if (!disaster) throw new AppError("NO_ACTIVE_DISASTER");

    const householdId = await userRepository.insertHousehold(tx);
    const items = [];
    for (const member of values) {
      const user = await userRepository.insertMember(tx, {
        ...member,
        householdId,
      });
      const checkin = await checkinRepository.insertByAdmin(tx, {
        userId: user.id,
        shelterId,
        disasterId: disaster.id,
        checkedInAt: now,
      });
      items.push({
        user: withAgeGroup(user, now),
        checkin: toCheckin(checkin),
      });
    }
    return { householdId, items };
  });
}

/** 管理画面からの代理チェックアウト。世帯の制約はない */
export async function proxyCheckout(checkinId: string) {
  const db = getDb();
  const row = await checkinRepository.markCheckedOut(db, checkinId, new Date());
  if (row) return toCheckin(row);

  const existing = await checkinRepository.findById(db, checkinId);
  throw new AppError(existing ? "NOT_CHECKED_IN" : "CHECKIN_NOT_FOUND");
}

export function checkIn(
  user: userRepository.UserRow,
  shelterId: string,
  userIds = [user.id],
  attributes: (Partial<userRepository.Attributes> & { userId: string })[] = [],
) {
  const ids = [...new Set(userIds.map((id) => id.toLowerCase()))];
  const patches = new Map<string, Partial<userRepository.Attributes>>();
  for (const { userId, ...patch } of attributes) {
    const id = userId.toLowerCase();
    if (!ids.includes(id) || patches.has(id))
      throw new AppError("INVALID_REQUEST");
    patches.set(id, patch);
  }
  return getDb().transaction(async (tx) => {
    await userRepository.lockHousehold(tx, user.householdId);
    const members = await userRepository.findByHouseholdId(
      tx,
      user.householdId,
    );
    const memberIds = new Set(members.map((member) => member.id));
    if (ids.some((id) => !memberIds.has(id))) throw new AppError("FORBIDDEN");
    if (!(await shelterRepository.existsById(tx, shelterId))) {
      throw new AppError("SHELTER_NOT_FOUND");
    }
    const disaster = await disasterRepository.findActive(tx, "share");
    if (!disaster) throw new AppError("NO_ACTIVE_DISASTER");
    // 世帯まとめてのチェックインでは、対象メンバー全員に同じ値を記録する
    const wasForecasted = await forecastService.wasHouseholdForecasted(
      tx,
      members.map((member) => member.id),
      shelterId,
      new Date(),
    );

    const conflicts: {
      userId: string;
      checkinId: string;
      shelter: { id: string; name: string };
    }[] = [];
    const rows = new Map<string, checkinRepository.CheckinRow>();
    for (const userId of [...ids].sort()) {
      while (!rows.has(userId)) {
        const [existing] = await checkinRepository.findActiveByUsers(
          tx,
          [userId],
          "update",
        );
        if (existing) {
          const { shelterName, ...row } = existing;
          if (row.shelterId !== shelterId.toLowerCase()) {
            conflicts.push({
              userId,
              checkinId: row.id,
              shelter: { id: row.shelterId, name: shelterName },
            });
          }
          rows.set(userId, row);
        } else {
          const row = await checkinRepository.insertIfAbsent(tx, {
            userId,
            shelterId,
            disasterId: disaster.id,
            wasForecasted,
          });
          if (row) rows.set(userId, row);
        }
      }
    }
    if (conflicts.length) {
      throw new AppError("ALREADY_CHECKED_IN", undefined, { conflicts });
    }
    // チェックインした人の位置の履歴は消す。チェックアウトした後に、
    // チェックイン前の（避難所の近くの）点で再び予測に入らないようにする
    await locationRepository.deleteByUsers(tx, ids);
    for (const id of [...patches.keys()].sort()) {
      const patch = patches.get(id);
      if (!patch) continue;
      const current = await userRepository.lockUser(tx, id);
      await userRepository.updateMember(tx, id, attributePatch(current, patch));
    }
    return {
      items: ids.map((id) => {
        const row = rows.get(id);
        if (!row) throw new Error("Missing check-in result");
        return toCheckin(row);
      }),
    };
  });
}

export async function checkOut(
  user: userRepository.UserRow,
  checkinId: string,
) {
  const db = getDb();
  const existing = await checkinRepository.findById(db, checkinId);
  if (!existing) throw new AppError("CHECKIN_NOT_FOUND");
  const member = await userRepository.findById(db, existing.userId);
  if (member?.householdId !== user.householdId) throw new AppError("FORBIDDEN");
  return proxyCheckout(checkinId);
}

export async function getMyCheckins(user: userRepository.UserRow) {
  const db = getDb();
  const members = await userRepository.findByHouseholdId(db, user.householdId);
  const rows = await checkinRepository.findActiveByUsers(
    db,
    members.map((member) => member.id),
  );
  const byUser = new Map(rows.map((row) => [row.userId, row]));
  return {
    items: members.map(({ id, name }) => {
      const row = byUser.get(id);
      return {
        user: { id, name },
        checkin: row
          ? {
              id: row.id,
              shelter: { id: row.shelterId, name: row.shelterName },
              checkedInAt: row.checkedInAt.toISOString(),
            }
          : null,
      };
    }),
  };
}
