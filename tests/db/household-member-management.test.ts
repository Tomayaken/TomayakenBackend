import { eq, sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { app } from "../../src/app.js";
import { checkins, users } from "../../src/db/schema.js";
import { SEED_IDS, seed } from "../../src/db/seed.js";
import { asUser, createCheckin, createUser } from "./fixtures.js";
import { testDb } from "./helpers.js";

const db = testDb();
const members = "/me/household/members";
const shelterId = SEED_IDS.shelters.gymnasium;
const missingId = "01a19fe0-0000-7000-8000-000000000000";

async function request(
  path: string,
  method: string,
  actor: string,
  body?: unknown,
) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: { ...asUser(actor), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

it("edits self and household members and reuses the attribute update rules", async () => {
  const owner = await createUser(db);
  const deviceMember = await createUser(db, { householdId: owner.householdId });
  const family = await createUser(db, {
    householdId: owner.householdId,
    hasDevice: false,
    gender: "unanswered",
    careNeeds: ["other"],
    careNeedsOther: "Previous",
  });
  const outsider = await createUser(db);
  for (const member of [owner, deviceMember, family]) {
    const response = await request(
      `${members}/${member.id}`,
      "PATCH",
      owner.id,
      { name: "Edited" },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: member.id,
      name: "Edited",
    });
  }
  const path = `${members}/${family.id}`;
  const edited = await request(path, "PATCH", owner.id, {
    careNeedsOther: "New",
  });
  expect(await edited.json()).toMatchObject({
    gender: "unanswered",
    careNeeds: ["other"],
    careNeedsOther: "New",
  });
  const cleared = await request(path, "PATCH", owner.id, {
    gender: null,
    careNeeds: [],
  });
  expect(await cleared.json()).toMatchObject({
    gender: null,
    careNeeds: [],
    careNeedsOther: null,
  });
  await expectError(
    await request(path, "PATCH", owner.id, { careNeedsOther: "Invalid" }),
    400,
    "INVALID_REQUEST",
  );
  await expectError(
    await request(path, "PATCH", owner.id, { name: null }),
    400,
    "INVALID_REQUEST",
  );
  await expectError(
    await request(path, "PATCH", outsider.id, {}),
    403,
    "FORBIDDEN",
  );
  await expectError(
    await request(`${members}/${missingId}`, "PATCH", owner.id, {}),
    404,
    "USER_NOT_FOUND",
  );
});

it("detaches eligible family members with history intact and excludes them from household APIs", async () => {
  await seed(db);
  const owner = await createUser(db);
  const family = await createUser(db, {
    householdId: owner.householdId,
    hasDevice: false,
  });
  const deviceMember = await createUser(db, { householdId: owner.householdId });
  const outsider = await createUser(db, { hasDevice: false });
  const detach = `${members}/${family.id}`;
  for (const member of [owner, deviceMember, outsider]) {
    await expectError(
      await request(`${members}/${member.id}`, "DELETE", owner.id),
      403,
      "FORBIDDEN",
    );
  }
  await expectError(
    await request(`${members}/${missingId}`, "DELETE", owner.id),
    404,
    "USER_NOT_FOUND",
  );
  const stay = await createCheckin(db, {
    userId: family.id,
    shelterId,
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
  const response = await request(detach, "DELETE", owner.id);
  expect(response.status).toBe(200);
  const remaining = [owner.id, deviceMember.id].sort();
  expect(
    (await response.json()).members.map(({ id }: { id: string }) => id).sort(),
  ).toEqual(remaining);
  const current = await request("/me/household", "GET", owner.id);
  expect(
    (await current.json()).members.map(({ id }: { id: string }) => id).sort(),
  ).toEqual(remaining);
  const stays = await request("/me/checkins", "GET", owner.id);
  expect(
    (await stays.json()).items
      .map(({ user }: { user: { id: string } }) => user.id)
      .sort(),
  ).toEqual(remaining);
  await expectError(
    await request(detach, "DELETE", owner.id),
    403,
    "FORBIDDEN",
  );
  await expectError(
    await request(`/shelters/${shelterId}/checkins`, "POST", owner.id, {
      userIds: [owner.id, family.id],
    }),
    403,
    "FORBIDDEN",
  );
  expect(await db.select().from(checkins)).toMatchObject([
    { id: stay.id, userId: family.id, checkedOutAt: expect.any(Date) },
  ]);
});

async function waitForBlockedQuery(pattern: string) {
  await vi.waitFor(
    async () => {
      const { rows } = await db.execute(sql`
      select pid from pg_stat_activity
      where wait_event_type = 'Lock' and lower(query) like ${pattern}
    `);
      expect(rows).not.toHaveLength(0);
    },
    { timeout: 2000 },
  );
}

it.each(["checkin", "detach"] as const)(
  "serializes the race when %s holds the household lock first",
  async (first) => {
    await seed(db);
    const owner = await createUser(db);
    const family = await createUser(db, {
      householdId: owner.householdId,
      hasDevice: false,
    });
    const operations = {
      detach: () => request(`${members}/${family.id}`, "DELETE", owner.id),
      checkin: () =>
        request(`/shelters/${shelterId}/checkins`, "POST", owner.id, {
          userIds: [family.id],
        }),
    };
    const second = first === "checkin" ? "detach" : "checkin";
    const pending: Promise<Response>[] = [];
    try {
      await db.transaction(async (tx) => {
        await tx
          .select()
          .from(users)
          .where(eq(users.id, family.id))
          .for("update");
        pending.push(operations[first]());
        await waitForBlockedQuery(
          first === "checkin"
            ? 'insert into "checkins"%'
            : 'select % from "users"%for no key update%',
        );
        pending.push(operations[second]());
        await waitForBlockedQuery(
          'select % from "households"%for no key update%',
        );
      });
    } finally {
      await Promise.all(pending);
    }
    const [winner, loser] = await Promise.all(pending);
    if (!winner || !loser) throw new Error("Both requests must run");
    const [row] = await db.select().from(users).where(eq(users.id, family.id));
    if (first === "checkin") {
      expect(winner.status).toBe(201);
      await expectError(loser, 409, "MEMBER_CHECKED_IN");
      expect(row?.householdId).toBe(owner.householdId);
      expect(await db.select().from(checkins)).toMatchObject([
        { userId: family.id, checkedOutAt: null },
      ]);
    } else {
      expect(winner.status).toBe(200);
      await expectError(loser, 403, "FORBIDDEN");
      expect(row?.householdId).not.toBe(owner.householdId);
      expect(await db.select().from(checkins)).toHaveLength(0);
    }
  },
);
