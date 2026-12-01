import { expect, it } from "vitest";
import { ageGroup } from "../src/lib/age-group.js";

it.each([
  ["2023-12", "infant", "child"],
  ["2013-12", "child", "adult"],
  ["1961-12", "adult", "elderly"],
  [null, null, null],
] as const)(
  "calculates the age group for %s at a JST month boundary",
  (birth, before, after) => {
    expect(ageGroup(birth, new Date("2026-11-30T14:59:59.999Z"))).toBe(before);
    expect(ageGroup(birth, new Date("2026-11-30T15:00:00.000Z"))).toBe(after);
  },
);
