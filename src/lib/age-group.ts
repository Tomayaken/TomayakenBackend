export function currentYearMonth(now = new Date()) {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

function monthIndex(yearMonth: string) {
  return Number(yearMonth.slice(0, 4)) * 12 + Number(yearMonth.slice(5, 7));
}

export const AGE_GROUPS = ["infant", "child", "adult", "elderly"] as const;

export function ageGroup(
  birthYearMonth: string | null,
  now: Date,
): (typeof AGE_GROUPS)[number] | null {
  if (birthYearMonth === null) return null;
  const months = monthIndex(currentYearMonth(now)) - monthIndex(birthYearMonth);
  if (months < 36) return "infant";
  if (months < 156) return "child";
  if (months < 780) return "adult";
  return "elderly";
}
