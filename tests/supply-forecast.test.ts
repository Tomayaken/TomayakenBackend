import { describe, expect, it } from "vitest";
import { destinationPoint } from "../src/lib/geo.js";
import {
  estimateTargetCounts,
  type PersonAttributes,
  planTransfers,
  requiredQuantity,
  type ShelterPopulation,
  type Stayer,
  type SupplyTarget,
  targetStatus,
} from "../src/lib/supply-forecast.js";

const ALL: SupplyTarget = { ageGroups: null, genders: null, careNeeds: [] };
const INFANT: SupplyTarget = {
  ageGroups: ["infant"],
  genders: null,
  careNeeds: null,
};

const person = (
  ageGroup: string | null,
  extra: Partial<PersonAttributes> = {},
): PersonAttributes => ({ ageGroup, gender: null, careNeeds: null, ...extra });

const stayer = (
  ageGroup: string | null,
  registeredBy: Stayer["registeredBy"] = "user",
): Stayer => ({ ...person(ageGroup), registeredBy });

const repeat = <T>(n: number, make: () => T): T[] =>
  Array.from({ length: n }, make);

function population(
  values: Partial<ShelterPopulation> & { shelterId: string },
): ShelterPopulation {
  return {
    currentOccupancy: values.stayers?.length ?? 0,
    stayers: [],
    forecastMembers: [],
    observed: values.forecastMembers?.length ?? 0,
    estimated: values.forecastMembers?.length ?? 0,
    ...values,
  };
}

describe("例3: 物資の必要量と属性補完", () => {
  // 例2の第一小学校: 滞在者100人、180分以内の予測 observed 15 → estimated 38
  const school = population({
    shelterId: "school",
    stayers: [
      // 受付の代理登録で年齢入力済み20人（乳幼児2人）
      ...repeat(2, () => stayer("infant", "admin")),
      ...repeat(18, () => stayer("adult", "admin")),
      // アプリ登録で年齢入力済み60人（乳幼児2人）→ 入力済み80人のうち乳幼児4人
      ...repeat(2, () => stayer("infant")),
      ...repeat(58, () => stayer("adult")),
      // 年齢が未入力の20人
      ...repeat(20, () => stayer(null)),
    ],
    // アプリ予測15人のうち年齢入力済み12人（乳幼児1人）、未入力3人
    forecastMembers: [
      person("infant"),
      ...repeat(11, () => person("adult")),
      ...repeat(3, () => person(null)),
    ],
    observed: 15,
    estimated: 38,
  });

  it("水（全員・daily・1人3本）は 138人分 414本で 114本不足", () => {
    const targetCount = estimateTargetCounts(ALL, [school]).get("school");
    expect(targetCount).toBe(138);
    const required = requiredQuantity(
      targetCount ?? 0,
      { consumptionType: "daily", quantityPerPerson: 3 },
      1,
    );
    expect(required).toBe(414);
    expect(300 - required).toBe(-114);
  });

  it("毛布（全員・per_person・1人1枚）は 138枚で 12枚余剰。日数を掛けない", () => {
    const blanket = {
      consumptionType: "per_person",
      quantityPerPerson: 1,
    } as const;
    expect(requiredQuantity(138, blanket, 1)).toBe(138);
    expect(requiredQuantity(138, blanket, 2)).toBe(138);
    expect(150 - requiredQuantity(138, blanket, 1)).toBe(12);
  });

  it("乳児用ミルク（infant・daily・1人6食）は 5 + 1.15 + 2.3 = 8.45 → 9人、54食", () => {
    const targetCount = estimateTargetCounts(INFANT, [school]).get("school");
    expect(targetCount).toBe(9);
    expect(
      requiredQuantity(
        targetCount ?? 0,
        { consumptionType: "daily", quantityPerPerson: 6 },
        1,
      ),
    ).toBe(54);
  });
});

describe("対象属性の判定", () => {
  const ELDERLY_OR_CARE: SupplyTarget = {
    ageGroups: ["elderly"],
    genders: null,
    careNeeds: ["nursing_care"],
  };

  it("いずれかの条件に当てはまれば対象（OR条件）、重複して数えない", () => {
    const both = person("elderly", { careNeeds: ["nursing_care"] });
    expect(targetStatus(both, ELDERLY_OR_CARE)).toBe("match");
    expect(
      targetStatus(
        person("adult", { careNeeds: ["nursing_care"] }),
        ELDERLY_OR_CARE,
      ),
    ).toBe("match");
    const counts = estimateTargetCounts(ELDERLY_OR_CARE, [
      population({
        shelterId: "s",
        stayers: [{ ...both, registeredBy: "user" }],
      }),
    ]);
    expect(counts.get("s")).toBe(1);
  });

  it("一致せず、見る属性がすべて入力済みなら対象外。どれかが未入力なら判定できない", () => {
    expect(
      targetStatus(person("adult", { careNeeds: [] }), ELDERLY_OR_CARE),
    ).toBe("no_match");
    expect(targetStatus(person("adult"), ELDERLY_OR_CARE)).toBe("unknown");
    expect(targetStatus(person(null, { careNeeds: [] }), ELDERLY_OR_CARE)).toBe(
      "unknown",
    );
    // 一方の条件で一致すれば、もう一方が未入力でも確定する
    expect(
      targetStatus(
        person(null, { careNeeds: ["nursing_care"] }),
        ELDERLY_OR_CARE,
      ),
    ).toBe("match");
  });

  it("性別の unanswered は入力済みとして扱い、対象の性別には当てはまらない", () => {
    const female: SupplyTarget = {
      ageGroups: null,
      genders: ["female"],
      careNeeds: null,
    };
    expect(targetStatus(person(null, { gender: "female" }), female)).toBe(
      "match",
    );
    expect(targetStatus(person(null, { gender: "unanswered" }), female)).toBe(
      "no_match",
    );
    expect(targetStatus(person(null), female)).toBe("unknown");
  });
});

describe("属性補完のフォールバック", () => {
  it("避難所に判定が確定する滞在者がいなければ全避難所の滞在者の割合を使う", () => {
    const counts = estimateTargetCounts(INFANT, [
      population({ shelterId: "a", stayers: [stayer(null), stayer(null)] }),
      population({
        shelterId: "b",
        stayers: [stayer("infant"), ...repeat(3, () => stayer("adult"))],
      }),
    ]);
    // a: 未入力2人 × 全体の割合 0.25 = 0.5 → 1
    expect(counts.get("a")).toBe(1);
    expect(counts.get("b")).toBe(1);
  });

  it("どこにも判定が確定する滞在者がいなければ 0", () => {
    const counts = estimateTargetCounts(INFANT, [
      population({
        shelterId: "a",
        stayers: [stayer(null)],
        forecastMembers: [person(null)],
        observed: 1,
        estimated: 3,
      }),
    ]);
    expect(counts.get("a")).toBe(0);
  });

  it("上乗せ分は 避難所の代理登録者 → 全避難所の代理登録者 → 避難所の滞在者 → 全避難所の滞在者 の順", () => {
    const uncovered = { observed: 0, estimated: 10 };
    // a の代理登録者は乳幼児の割合 0.5
    const withAdmin = population({
      shelterId: "a",
      stayers: [stayer("infant", "admin"), stayer("adult", "admin")],
      ...uncovered,
    });
    // b は代理登録者がいないので全避難所の代理登録者（0.5）
    const noAdmin = population({
      shelterId: "b",
      stayers: repeat(4, () => stayer("adult")),
      ...uncovered,
    });
    const counts = estimateTargetCounts(INFANT, [withAdmin, noAdmin]);
    // a: 確定1人 + 10 × 0.5 = 6
    expect(counts.get("a")).toBe(6);
    // b: 10 × 0.5 = 5
    expect(counts.get("b")).toBe(5);

    // 代理登録者がどこにもいなければ、その避難所の滞在者の割合（0.25）
    const local = population({
      shelterId: "c",
      stayers: [stayer("infant"), ...repeat(3, () => stayer("adult"))],
      ...uncovered,
    });
    expect(estimateTargetCounts(INFANT, [local]).get("c")).toBe(
      Math.ceil(1 + 10 * 0.25),
    );

    // その避難所に確定する滞在者もいなければ、全避難所の滞在者の割合（0.25）
    const empty = population({ shelterId: "d", ...uncovered });
    expect(estimateTargetCounts(INFANT, [local, empty]).get("d")).toBe(
      Math.ceil(10 * 0.25),
    );

    // 誰もいなければ 0
    expect(estimateTargetCounts(INFANT, [empty]).get("d")).toBe(0);
  });
});

describe("移送の提案", () => {
  const origin = { latitude: 35.68, longitude: 139.76 };
  const place = (bearing: number, distance: number) =>
    destinationPoint(origin, bearing, distance);

  it("不足量が大きい順に、近い余剰避難所から引き当てる", () => {
    const plans = planTransfers([
      { shelterId: "need-small", balance: -10, ...origin },
      { shelterId: "need-big", balance: -50, ...place(0, 1000) },
      { shelterId: "near-big", balance: 30, ...place(0, 1500) },
      { shelterId: "far", balance: 100, ...place(0, 5000) },
      { shelterId: "even", balance: 0, ...place(90, 100) },
    ]);
    expect(plans.map(({ distanceMeters: _, ...p }) => p)).toEqual([
      { fromShelterId: "near-big", toShelterId: "need-big", quantity: 30 },
      { fromShelterId: "far", toShelterId: "need-big", quantity: 20 },
      { fromShelterId: "far", toShelterId: "need-small", quantity: 10 },
    ]);
    expect(plans[0]?.distanceMeters).toBe(500);
  });

  it("同じ不足量なら shelterId 昇順、同じ距離なら余剰残量が大きい順、さらに shelterId 昇順", () => {
    const plans = planTransfers([
      { shelterId: "b-need", balance: -5, ...origin },
      { shelterId: "a-need", balance: -5, ...origin },
      { shelterId: "z-small", balance: 3, ...place(0, 100) },
      { shelterId: "y-big", balance: 4, ...place(0, 100) },
      { shelterId: "x-small", balance: 3, ...place(0, 100) },
    ]);
    expect(
      plans.map((p) => [p.fromShelterId, p.toShelterId, p.quantity]),
    ).toEqual([
      // a-need: 残量 y4 > x3 = z3 → y から4、x（z より id が小さい）から1
      ["y-big", "a-need", 4],
      ["x-small", "a-need", 1],
      // b-need: 残量 z3 > x2 → z から3、x から2
      ["z-small", "b-need", 3],
      ["x-small", "b-need", 2],
    ]);
  });

  it("余剰がなくなれば残りの不足には割り当てない", () => {
    const plans = planTransfers([
      { shelterId: "a", balance: -10, ...origin },
      { shelterId: "b", balance: -10, ...origin },
      { shelterId: "c", balance: 4, ...place(0, 100) },
    ]);
    expect(plans.map((p) => [p.toShelterId, p.quantity])).toEqual([["a", 4]]);
  });
});
