import { ceilCount } from "./arrival-forecast.js";
import { distanceMeters, type LatLng } from "./geo.js";

/**
 * 物資の必要量・属性補完・移送の提案（docs/arrival-forecast.md「5. 物資の必要量・属性補完・移送の提案」）。
 */

export type PersonAttributes = {
  /** 年齢区分。生まれた年月が未入力なら null */
  ageGroup: string | null;
  /** 性別。未入力なら null */
  gender: string | null;
  /** 配慮の種類。空の配列は「配慮は不要」、null は未入力 */
  careNeeds: readonly string[] | null;
};

export type SupplyTarget = {
  ageGroups: readonly string[] | null;
  genders: readonly string[] | null;
  careNeeds: readonly string[] | null;
};

const specified = (values: readonly string[] | null): values is string[] =>
  values !== null && values.length > 0;

/** 対象属性が1つでも指定されているか（すべて未指定なら全員が対象） */
export function hasTarget(target: SupplyTarget): boolean {
  return (
    specified(target.ageGroups) ||
    specified(target.genders) ||
    specified(target.careNeeds)
  );
}

export type TargetStatus = "match" | "no_match" | "unknown";

/**
 * 1人がその物資の対象か。指定された条件のどれかに一致すれば match（OR条件）、
 * 一致せず、物資が見る属性がすべて入力済みなら no_match、それ以外は unknown。
 */
export function targetStatus(
  person: PersonAttributes,
  target: SupplyTarget,
): TargetStatus {
  let unknown = false;
  const check = (
    values: readonly string[] | null,
    has: () => boolean | null,
  ) => {
    if (!specified(values)) return false;
    const result = has();
    if (result === null) unknown = true;
    return result === true;
  };
  const matched =
    check(target.ageGroups, () =>
      person.ageGroup === null
        ? null
        : (target.ageGroups?.includes(person.ageGroup) ?? false),
    ) ||
    check(target.genders, () =>
      person.gender === null
        ? null
        : (target.genders?.includes(person.gender) ?? false),
    ) ||
    check(target.careNeeds, () =>
      person.careNeeds === null
        ? null
        : person.careNeeds.some((need) => target.careNeeds?.includes(need)),
    );
  if (matched) return "match";
  return unknown ? "unknown" : "no_match";
}

/** 判定が確定する人の中で対象に当てはまる割合。確定する人がいなければ undefined */
function matchRatio(
  people: readonly PersonAttributes[],
  target: SupplyTarget,
): number | undefined {
  let confirmed = 0;
  let matched = 0;
  for (const person of people) {
    const status = targetStatus(person, target);
    if (status === "unknown") continue;
    confirmed++;
    if (status === "match") matched++;
  }
  return confirmed === 0 ? undefined : matched / confirmed;
}

export type Stayer = PersonAttributes & {
  /** 利用者アプリからの登録か、受付の代理登録か */
  registeredBy: "user" | "admin";
};

export type ShelterPopulation = {
  shelterId: string;
  currentOccupancy: number;
  /** 現在の滞在者 */
  stayers: readonly Stayer[];
  /** 180分以内のアプリ予測の対象メンバー（observed の内訳） */
  forecastMembers: readonly PersonAttributes[];
  /** 180分以内の補正前の予測人数 */
  observed: number;
  /** 180分以内の補正後の予測人数 */
  estimated: number;
};

/**
 * 物資の対象人数（端数切り上げ）を避難所ごとに見積もる。
 * - 全員対象の物資: 現在人数 + 180分以内の補正後予測人数
 * - 属性対象の物資: 確定実数 + 未入力分 × 滞在者の割合 + カバー率の上乗せ分 × 代理登録者の割合
 */
export function estimateTargetCounts(
  target: SupplyTarget,
  populations: readonly ShelterPopulation[],
): Map<string, number> {
  if (!hasTarget(target)) {
    return new Map(
      populations.map((p) => [p.shelterId, p.currentOccupancy + p.estimated]),
    );
  }
  const allStayers = populations.flatMap((p) => p.stayers);
  const allAdmin = allStayers.filter((s) => s.registeredBy === "admin");
  const overallRatio = matchRatio(allStayers, target);
  const overallAdminRatio = matchRatio(allAdmin, target);

  return new Map(
    populations.map((p) => {
      const localRatio = matchRatio(p.stayers, target);
      const r = localRatio ?? overallRatio ?? 0;
      const rAdmin =
        matchRatio(
          p.stayers.filter((s) => s.registeredBy === "admin"),
          target,
        ) ??
        overallAdminRatio ??
        localRatio ??
        overallRatio ??
        0;
      let confirmedMatches = 0;
      let unknown = 0;
      for (const person of [...p.stayers, ...p.forecastMembers]) {
        const status = targetStatus(person, target);
        if (status === "match") confirmedMatches++;
        else if (status === "unknown") unknown++;
      }
      const uncovered = Math.max(0, p.estimated - p.observed);
      return [
        p.shelterId,
        ceilCount(confirmedMatches + unknown * r + uncovered * rAdmin),
      ];
    }),
  );
}

export type SupplyRequirement = {
  consumptionType: "daily" | "per_person";
  quantityPerPerson: number;
};

/** 必要量: daily は ceil(対象人数 × 1人あたり × 日数)、per_person は ceil(対象人数 × 1人あたり) */
export function requiredQuantity(
  targetCount: number,
  supply: SupplyRequirement,
  days: number,
): number {
  const base = targetCount * supply.quantityPerPerson;
  return ceilCount(supply.consumptionType === "daily" ? base * days : base);
}

export type ShelterBalance = LatLng & {
  shelterId: string;
  /** currentStock - required（正なら余剰、負なら不足） */
  balance: number;
};

export type TransferPlan = {
  fromShelterId: string;
  toShelterId: string;
  quantity: number;
  /** 避難所間の直線距離（m、四捨五入） */
  distanceMeters: number;
};

/**
 * 1つの物資について移送の提案を作る。不足量が大きい避難所（同数なら shelterId 昇順）から順に、
 * 直線距離が近い余剰避難所（同距離なら余剰残量が大きい順、さらに shelterId 昇順）から引き当てる。
 */
export function planTransfers(
  balances: readonly ShelterBalance[],
): TransferPlan[] {
  const byId = (a: { shelterId: string }, b: { shelterId: string }) =>
    a.shelterId < b.shelterId ? -1 : a.shelterId > b.shelterId ? 1 : 0;
  const deficits = balances
    .filter((b) => b.balance < 0)
    .sort((a, b) => a.balance - b.balance || byId(a, b));
  const surpluses = balances
    .filter((b) => b.balance > 0)
    .map((b) => ({ ...b, remaining: b.balance }));

  const plans: TransferPlan[] = [];
  for (const deficit of deficits) {
    let need = -deficit.balance;
    const candidates = surpluses
      .filter((s) => s.remaining > 0)
      .map((s) => ({ surplus: s, distance: distanceMeters(deficit, s) }))
      .sort(
        (a, b) =>
          a.distance - b.distance ||
          b.surplus.remaining - a.surplus.remaining ||
          byId(a.surplus, b.surplus),
      );
    for (const { surplus, distance } of candidates) {
      if (need === 0) break;
      const quantity = Math.min(need, surplus.remaining);
      plans.push({
        fromShelterId: surplus.shelterId,
        toShelterId: deficit.shelterId,
        quantity,
        distanceMeters: Math.round(distance),
      });
      need -= quantity;
      surplus.remaining -= quantity;
    }
    if (surpluses.every((s) => s.remaining === 0)) break;
  }
  return plans;
}
