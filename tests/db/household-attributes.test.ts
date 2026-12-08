import { expect, it } from "vitest";
import { app } from "../../src/app.js";
import { checkins } from "../../src/db/schema.js";
import { SEED_IDS, seed } from "../../src/db/seed.js";
import { ADMIN_AUTH } from "../admin-auth.js";
import { asUser, createCheckin, createUser } from "./fixtures.js";
import { testDb } from "./helpers.js";

const db = testDb();
const household = "/me/household";
const members = `${household}/members`;
const shelter = SEED_IDS.shelters.gymnasium;
const entry = `/shelters/${shelter}/checkins`;
const missing = "01a19fe0-0000-7000-8000-000000000000";

/** API（PUT /users）で登録した利用者の端末トークン。createUser で作った利用者は asUser を使う */
const deviceTokens = new Map<string, string>();

function actorHeaders(actor: string) {
  const token = deviceTokens.get(actor);
  return token ? { Authorization: `Bearer ${token}` } : asUser(actor);
}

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
      ...(actor ? actorHeaders(actor) : {}),
      ...(path.startsWith("/admin/") ? ADMIN_AUTH : {}),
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
  expect(enrolled.status).toBe(201);
  const enrolledBody = await enrolled.json();
  expect(enrolledBody).toMatchObject({
    gender: "unanswered",
    careNeeds: null,
    careNeedsOther: null,
  });
  deviceTokens.set(missing, enrolledBody.deviceToken);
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
  const put = await request(`/users/${missing}`, "PUT", missing, {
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
  const update = (attributes: object) =>
    request(`/users/${missing}`, "PUT", missing, {
      name: "Updated",
      ...attributes,
    });
  expect((await update({ careNeedsOther: "x".repeat(100) })).status).toBe(200);
  await expectError(
    await update({ careNeedsOther: "x".repeat(101) }),
    400,
    "INVALID_REQUEST",
  );
  expect(await (await request(household, "GET", missing)).json()).toMatchObject(
    {
      members: [{ careNeedsOther: "x".repeat(100) }, { careNeeds: [] }],
    },
  );
  expect((await update({ gender: null, careNeeds: [] })).status).toBe(200);
  expect(await (await request(household, "GET", missing)).json()).toMatchObject(
    {
      members: [
        { gender: null, careNeeds: [], careNeedsOther: null },
        { careNeeds: [] },
      ],
    },
  );
  await expectError(
    await update({ careNeedsOther: "Invalid" }),
    400,
    "INVALID_REQUEST",
  );
  expect((await update({ careNeeds: null })).status).toBe(200);
  expect(await (await request(household, "GET", missing)).json()).toMatchObject(
    {
      members: [{ careNeeds: null }, { careNeeds: [] }],
    },
  );
});

it("saves checkin attributes atomically and returns them only in allowed responses", async () => {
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
});
