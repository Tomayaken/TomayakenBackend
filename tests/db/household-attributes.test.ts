import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { app } from "../../src/app.js";
import { checkins, disasters } from "../../src/db/schema.js";
import { SEED_IDS, seed } from "../../src/db/seed.js";
import { createCheckin, createUser } from "./fixtures.js";
import { testDb } from "./helpers.js";

const db = testDb();
const household = "/me/household";
const members = `${household}/members`;
const shelter = SEED_IDS.shelters.gymnasium;
const entry = `/shelters/${shelter}/checkins`;
const missing = "01a19fe0-0000-7000-8000-000000000000";

async function request(
  path: string,
  method: string,
  actor?: string,
  body?: unknown,
) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(actor ? { "X-User-Id": actor } : {}),
      ...(path.startsWith("/admin/")
        ? { Authorization: "Bearer attribute-test" }
        : {}),
    },
    body: JSON.stringify(body),
  });
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

it("writes attributes, preserves omitted values, and keeps unauthenticated responses private", async () => {
  const enrolled = await request(`/users/${missing}`, "PUT", undefined, {
    name: "Owner",
    gender: "unanswered",
    careNeeds: ["other"],
    careNeedsOther: "Private",
  });
  expect(enrolled.status).toBe(200);
  expect(await enrolled.json()).toMatchObject({
    gender: "unanswered",
    careNeeds: null,
    careNeedsOther: null,
  });
  const added = await request(members, "POST", missing, {
    name: "Family",
    birthYearMonth: "1950-01",
    careNeeds: [],
  });
  expect(added.status).toBe(201);
  expect(await added.json()).toMatchObject({
    ageGroup: "elderly",
    careNeeds: [],
  });
  const put = await request(`/users/${missing}`, "PUT", undefined, {
    name: "Updated",
    careNeedsOther: "Updated private",
  });
  expect(put.status).toBe(200);
  const outsider = await createUser(db);
  const other = await request(household, "GET", outsider.id);
  expect(await other.json()).toMatchObject({
    members: [{ id: outsider.id, careNeedsOther: null }],
  });
  const state = await request(household, "GET", missing);
  expect(await state.json()).toMatchObject({
    members: [
      { gender: "unanswered", careNeedsOther: "Updated private" },
      { ageGroup: "elderly", careNeeds: [] },
    ],
  });
  const patch = `${members}/${missing}`;
  const cleared = await request(patch, "PATCH", missing, {
    gender: null,
    careNeeds: [],
  });
  expect(await cleared.json()).toMatchObject({
    gender: null,
    careNeeds: [],
    careNeedsOther: null,
  });
  await expectError(
    await request(patch, "PATCH", missing, { careNeedsOther: "Invalid" }),
    400,
    "INVALID_REQUEST",
  );
  const reset = await request(patch, "PATCH", missing, { careNeeds: null });
  expect(await reset.json()).toMatchObject({
    careNeeds: null,
    careNeedsOther: null,
  });
  await expectError(
    await request(patch, "PATCH", outsider.id, { name: "Invalid" }),
    403,
    "FORBIDDEN",
  );
  await expectError(
    await request(`${members}/${outsider.id}`, "PATCH", outsider.id, {
      careNeedsOther: "x".repeat(101),
    }),
    400,
    "INVALID_REQUEST",
  );
  await expectError(
    await request(
      `${members}/01a19fe0-0000-7000-8000-000000000001`,
      "PATCH",
      missing,
      {},
    ),
    404,
    "USER_NOT_FOUND",
  );
});

it("saves checkin attributes atomically and counts only the current occupants", async () => {
  process.env.ADMIN_TOKEN = "attribute-test";
  await seed(db);
  const owner = await createUser(db);
  const member = await createUser(db, { householdId: owner.householdId });
  const otherShelter = SEED_IDS.shelters.communityCenter;
  await createCheckin(db, {
    userId: member.id,
    shelterId: otherShelter,
    disasterId: SEED_IDS.disaster,
  });
  const patch = {
    userId: owner.id,
    gender: "female",
    careNeeds: ["mobility", "medical"],
  };
  for (const attributes of [
    [patch, patch],
    [{ ...patch, userId: member.id }],
  ]) {
    await expectError(
      await request(entry, "POST", owner.id, { attributes }),
      400,
      "INVALID_REQUEST",
    );
  }
  await expectError(
    await request(entry, "POST", owner.id, {
      userIds: [owner.id, member.id],
      attributes: [patch],
    }),
    409,
    "ALREADY_CHECKED_IN",
  );
  expect(await db.select().from(checkins)).toHaveLength(1);
  expect(
    await (await request(household, "GET", owner.id)).json(),
  ).toMatchObject({ members: [{ gender: null }, { gender: null }] });
  await expectError(
    await request(entry, "POST", owner.id, {
      attributes: [{ userId: owner.id, careNeedsOther: "Invalid" }],
    }),
    400,
    "INVALID_REQUEST",
  );
  expect(await db.select().from(checkins)).toHaveLength(1);
  const entered = await request(entry, "POST", owner.id, {
    attributes: [patch],
  });
  expect(entered.status).toBe(201);
  expect((await entered.json()).items[0]).not.toHaveProperty("careNeeds");
  const unknown = await createUser(db);
  const checkedOut = await createUser(db);
  await createCheckin(db, {
    userId: unknown.id,
    shelterId: shelter,
    disasterId: SEED_IDS.disaster,
  });
  await createCheckin(db, {
    userId: checkedOut.id,
    shelterId: shelter,
    disasterId: SEED_IDS.disaster,
    checkedOutAt: new Date(),
  });
  const admin = `/admin${entry}`;
  const list = await request(admin, "GET");
  expect(await list.json()).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({
        user: expect.objectContaining({
          id: owner.id,
          gender: "female",
          careNeeds: patch.careNeeds,
        }),
      }),
    ]),
  });
  expect(await (await request(`${admin}/summary`, "GET")).json()).toMatchObject(
    {
      total: 2,
      byAgeGroup: { unknown: 2 },
      byGender: { female: 1, unknown: 1 },
      byCareNeed: { mobility: 1, medical: 1 },
      withCareNeeds: 1,
      careNeedsUnknown: 1,
    },
  );
  await db
    .update(disasters)
    .set({ status: "closed", endedAt: new Date() })
    .where(eq(disasters.id, SEED_IDS.disaster));
  expect(await (await request(`${admin}/summary`, "GET")).json()).toMatchObject(
    { total: 0, withCareNeeds: 0, careNeedsUnknown: 0 },
  );
  await expectError(
    await request(`/admin/shelters/${missing}/checkins/summary`, "GET"),
    404,
    "SHELTER_NOT_FOUND",
  );
});

it("preserves stay history when detaching and excludes the detached family member", async () => {
  await seed(db);
  const owner = await createUser(db);
  const member = await createUser(db, {
    householdId: owner.householdId,
    hasDevice: false,
  });
  const outsider = await createUser(db);
  const detach = `${members}/${member.id}`;
  await expectError(
    await request(detach, "DELETE", outsider.id),
    403,
    "FORBIDDEN",
  );
  await expectError(
    await request(`${members}/${owner.id}`, "DELETE", owner.id),
    403,
    "FORBIDDEN",
  );
  const stay = await createCheckin(db, {
    userId: member.id,
    shelterId: shelter,
    disasterId: SEED_IDS.disaster,
  });
  await expectError(
    await request(detach, "DELETE", owner.id),
    409,
    "MEMBER_CHECKED_IN",
  );
  await db
    .update(checkins)
    .set({ checkedOutAt: new Date() })
    .where(eq(checkins.id, stay.id));
  const removed = await request(detach, "DELETE", owner.id);
  expect(removed.status).toBe(200);
  expect(await removed.json()).toMatchObject({ members: [{ id: owner.id }] });
  await expectError(
    await request(entry, "POST", owner.id, { userIds: [member.id] }),
    403,
    "FORBIDDEN",
  );
  expect(await db.select().from(checkins)).toMatchObject([
    { id: stay.id, userId: member.id },
  ]);
});

it("serializes detaching a member against a household checkin", async () => {
  await seed(db);
  const owner = await createUser(db);
  const member = await createUser(db, {
    householdId: owner.householdId,
    hasDevice: false,
  });
  const [removed, entered] = await Promise.all([
    request(`${members}/${member.id}`, "DELETE", owner.id),
    request(entry, "POST", owner.id, { userIds: [member.id] }),
  ]);
  if (removed.status === 200) {
    await expectError(entered, 403, "FORBIDDEN");
    expect(await db.select().from(checkins)).toHaveLength(0);
  } else {
    await expectError(removed, 409, "MEMBER_CHECKED_IN");
    expect(entered.status).toBe(201);
    expect(await db.select().from(checkins)).toMatchObject([
      { userId: member.id, checkedOutAt: null },
    ]);
  }
});
