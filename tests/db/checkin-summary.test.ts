import { afterEach, expect, it, vi } from "vitest";
import { app } from "../../src/app.js";
import { SEED_IDS, seed } from "../../src/db/seed.js";
import { closeDisaster } from "../../src/services/disaster-service.js";
import { createCheckin, createDisaster, createUser } from "./fixtures.js";
import { testDb } from "./helpers.js";

const shelterId = SEED_IDS.shelters.gymnasium;
const missingId = "01a19fe0-0000-7000-8000-000000000000";
const zeroSummary = {
  total: 0,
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

async function requestSummary(id: string = shelterId, authorized = true) {
  vi.stubEnv("ADMIN_TOKEN", "summary-test-token");
  return app.request(`/api/v1/admin/shelters/${id}/checkins/summary`, {
    headers: authorized ? { Authorization: "Bearer summary-test-token" } : {},
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("aggregates only current occupants of this shelter and omits individual details", async () => {
  const db = testDb();
  await seed(db);
  const closed = await createDisaster(db, {
    status: "closed",
    startedAt: new Date("2025-01-01T00:00:00Z"),
    endedAt: new Date("2025-02-01T00:00:00Z"),
  });
  const infant = await createUser(db, {
    birthYearMonth: "2025-01",
    gender: "female",
    careNeeds: ["mobility", "other"],
    careNeedsOther: "Private",
  });
  const child = await createUser(db, {
    birthYearMonth: "2023-12",
    gender: "unanswered",
    careNeeds: [],
  });
  const adult = await createUser(db, {
    birthYearMonth: "2013-12",
    gender: "male",
    careNeeds: ["mobility"],
  });
  const elderly = await createUser(db, {
    birthYearMonth: "1961-12",
    gender: "other",
    careNeeds: [],
  });
  const unknown = await createUser(db);
  for (const user of [infant, child, adult, elderly, unknown]) {
    await createCheckin(db, {
      userId: user.id,
      shelterId,
      disasterId: SEED_IDS.disaster,
    });
  }
  for (const excluded of [
    { shelterId: SEED_IDS.shelters.communityCenter },
    { disasterId: closed.id },
    { checkedOutAt: new Date() },
  ]) {
    const user = await createUser(db);
    await createCheckin(db, {
      userId: user.id,
      shelterId,
      disasterId: SEED_IDS.disaster,
      ...excluded,
    });
  }

  vi.setSystemTime(new Date("2026-11-30T15:00:00Z"));
  const response = await requestSummary();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    total: 5,
    byAgeGroup: { infant: 1, child: 1, adult: 1, elderly: 1, unknown: 1 },
    byGender: { male: 1, female: 1, other: 1, unanswered: 1, unknown: 1 },
    byCareNeed: { ...zeroSummary.byCareNeed, mobility: 2, other: 1 },
    withCareNeeds: 2,
    careNeedsUnknown: 1,
  });
});

it("returns every counter as zero with no active disaster or no occupants", async () => {
  const db = testDb();
  await seed(db);
  const empty = await requestSummary();
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual(zeroSummary);
  await closeDisaster(SEED_IDS.disaster);
  const inactive = await requestSummary();
  expect(inactive.status).toBe(200);
  expect(await inactive.json()).toEqual(zeroSummary);
});

it("returns 404 for a missing shelter and rejects unauthenticated requests", async () => {
  const missing = await requestSummary(missingId);
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({
    error: { code: "SHELTER_NOT_FOUND" },
  });
  const unauthorized = await requestSummary(shelterId, false);
  expect(unauthorized.status).toBe(401);
  expect(await unauthorized.json()).toMatchObject({
    error: { code: "UNAUTHORIZED" },
  });
});
