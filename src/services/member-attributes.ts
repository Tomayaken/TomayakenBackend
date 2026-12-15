import { AppError } from "../errors/app-error.js";
import { ageGroup } from "../lib/age-group.js";
import type { Attributes } from "../repositories/user-repository.js";

export function attributePatch(
  current: Pick<Attributes, "careNeeds"> | undefined,
  { gender, birthYearMonth, careNeeds, careNeedsOther }: Partial<Attributes>,
): Partial<Attributes> {
  const effectiveNeeds =
    careNeeds === undefined ? current?.careNeeds : careNeeds;
  if (careNeedsOther != null && !effectiveNeeds?.includes("other")) {
    throw new AppError(
      "INVALID_REQUEST",
      'careNeedsOther requires "other" in careNeeds.',
    );
  }
  return {
    gender,
    birthYearMonth,
    careNeeds,
    careNeedsOther:
      careNeeds !== undefined && !careNeeds?.includes("other")
        ? null
        : careNeedsOther,
  };
}

export function withAgeGroup<T extends Attributes>(row: T, now: Date) {
  return { ...row, ageGroup: ageGroup(row.birthYearMonth, now) };
}
