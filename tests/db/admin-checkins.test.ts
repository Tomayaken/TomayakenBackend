import { eq, inArray, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../../src/app.js";
import {
  checkins,
  disasters,
  households,
  shelters,
  users,
} from "../../src/db/schema.js";
import { SEED_IDS, seed } from "../../src/db/seed.js";
import { currentYearMonth } from "../../src/lib/age-group.js";
import * as checkinService from "../../src/services/checkin-service.js";
import { closeDisaster } from "../../src/services/disaster-service.js";
import { ADMIN_AUTH as ADMIN } from "../admin-auth.js";
import {
  asUser,
  createCheckin,
  createDisaster,
  createUser,
} from "./fixtures.js";
import { testDb } from "./helpers.js";

const db = testDb();
const S = SEED_IDS.shelters;
const MISSING_ID = "01a19fe0-0000-7000-8000-000000000000";

beforeEach(async () => {
  await seed(db);
});

/** seed の active な災害に、指定した避難所のチェックインを作る */
async function checkIn(
  shelterId: string,
  values: { name?: string; checkedInAt?: Date; checkedOutAt?: Date } = {},
) {
  const user = await createUser(db, { name: values.name ?? "テスト利用者" });
  const checkin = await createCheckin(db, {
    disasterId: SEED_IDS.disaster,
    userId: user.id,
    shelterId,
    checkedInAt: values.checkedInAt ?? new Date(),
    checkedOutAt: values.checkedOutAt ?? null,
  });
  return { user, checkin };
}

describe("checkinService.listShelterCheckins", () => {
  it("activeな災害のチェックインを到着順に、利用者付きで返す", async () => {
    const later = await checkIn(S.gymnasium, {
      name: "山田花子",
      checkedInAt: new Date("2026-11-03T05:00:00Z"),
    });
    const earlier = await checkIn(S.gymnasium, {
      name: "山田太郎",
      checkedInAt: new Date("2026-11-03T04:00:00Z"),
    });
    await checkIn(S.communityCenter); // 別の避難所は含まない

    const items = await checkinService.listShelterCheckins(S.gymnasium, {
      activeOnly: false,
    });
    expect(items).toEqual([
      {
        id: earlier.checkin.id,
        user: {
          id: earlier.user.id,
          name: "山田太郎",
          householdId: earlier.user.householdId,
          gender: null,
          birthYearMonth: null,
          careNeeds: null,
          careNeedsOther: null,
          ageGroup: null,
        },
        checkedInAt: "2026-11-03T04:00:00.000Z",
        checkedOutAt: null,
      },
      expect.objectContaining({ id: later.checkin.id }),
    ]);
  });

  it("activeOnly ならチェックアウト済みを除く。省略時は含める", async () => {
    const staying = await checkIn(S.gymnasium);
    const left = await checkIn(S.gymnasium, {
      checkedOutAt: new Date("2026-11-03T06:00:00Z"),
    });

    const active = await checkinService.listShelterCheckins(S.gymnasium, {
      activeOnly: true,
    });
    expect(active.map((c) => c.id)).toEqual([staying.checkin.id]);

    const all = await checkinService.listShelterCheckins(S.gymnasium, {
      activeOnly: false,
    });
    expect(all.map((c) => c.id).sort()).toEqual(
      [staying.checkin.id, left.checkin.id].sort(),
    );
    expect(all.find((c) => c.id === left.checkin.id)?.checkedOutAt).toBe(
      "2026-11-03T06:00:00.000Z",
    );
  });

  it("終了した災害のチェックインは含まない", async () => {
    await db
      .update(disasters)
      .set({ status: "closed", endedAt: new Date() })
      .where(eq(disasters.id, SEED_IDS.disaster));
    const closedUser = await createUser(db);
    await createCheckin(db, {
      disasterId: SEED_IDS.disaster,
      userId: closedUser.id,
      shelterId: S.gymnasium,
      checkedOutAt: new Date(),
    });

    // activeな災害がないときは空
    expect(
      await checkinService.listShelterCheckins(S.gymnasium, {
        activeOnly: false,
      }),
    ).toEqual([]);

    // 新しい災害のチェックインだけが出る
    const current = await createDisaster(db);
    const user = await createUser(db);
    const checkin = await createCheckin(db, {
      disasterId: current.id,
      userId: user.id,
      shelterId: S.gymnasium,
    });
    const items = await checkinService.listShelterCheckins(S.gymnasium, {
      activeOnly: false,
    });
    expect(items.map((c) => c.id)).toEqual([checkin.id]);
  });

  it("存在しない避難所は SHELTER_NOT_FOUND", async () => {
    await expect(
      checkinService.listShelterCheckins(MISSING_ID, { activeOnly: false }),
    ).rejects.toMatchObject({ code: "SHELTER_NOT_FOUND" });
  });
});

describe("checkinService.proxyCheckout", () => {
  it("滞在中のチェックインをチェックアウトし、現在人数から外れる", async () => {
    const { checkin } = await checkIn(S.gymnasium);
    const result = await checkinService.proxyCheckout(checkin.id);
    expect(result).toMatchObject({
      id: checkin.id,
      shelterId: S.gymnasium,
      disasterId: SEED_IDS.disaster,
      checkedOutAt: expect.any(String),
    });

    const [row] = await db
      .select()
      .from(checkins)
      .where(eq(checkins.id, checkin.id));
    expect(row?.checkedOutAt).toBeInstanceOf(Date);
    const res = await app.request(`/api/v1/shelters/${S.gymnasium}`);
    expect(await res.json()).toMatchObject({ currentOccupancy: 0 });
  });

  it("チェックアウト済みなら NOT_CHECKED_IN", async () => {
    const { checkin } = await checkIn(S.gymnasium);
    await checkinService.proxyCheckout(checkin.id);
    await expect(
      checkinService.proxyCheckout(checkin.id),
    ).rejects.toMatchObject({ code: "NOT_CHECKED_IN" });
  });

  it("同時に呼んでも成功するのは1回だけ", async () => {
    const { checkin } = await checkIn(S.gymnasium);
    const results = await Promise.allSettled([
      checkinService.proxyCheckout(checkin.id),
      checkinService.proxyCheckout(checkin.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "NOT_CHECKED_IN" },
    });
  });

  it("存在しないチェックインは CHECKIN_NOT_FOUND", async () => {
    await expect(
      checkinService.proxyCheckout(MISSING_ID),
    ).rejects.toMatchObject({ code: "CHECKIN_NOT_FOUND" });
  });
});

describe("GET /api/v1/admin/shelters/:shelterId/checkins", () => {
  const url = (query = "") =>
    `/api/v1/admin/shelters/${S.gymnasium}/checkins${query}`;

  it("管理者トークンがなければ 401", async () => {
    const res = await app.request(url());
    expect(res.status).toBe(401);
  });

  it("status=active で滞在中だけを { items } で返す", async () => {
    const staying = await checkIn(S.gymnasium);
    await checkIn(S.gymnasium, { checkedOutAt: new Date() });

    const res = await app.request(url("?status=active"), { headers: ADMIN });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { id: string }[] };
    expect(body.items.map((c) => c.id)).toEqual([staying.checkin.id]);

    const all = await app.request(url(), { headers: ADMIN });
    expect(((await all.json()) as { items: unknown[] }).items).toHaveLength(2);
  });

  it("status に active 以外を渡すと 400", async () => {
    const res = await app.request(url("?status=all"), { headers: ADMIN });
    expect(res.status).toBe(400);
  });

  it("存在しない避難所は 404 SHELTER_NOT_FOUND", async () => {
    const res = await app.request(
      `/api/v1/admin/shelters/${MISSING_ID}/checkins`,
      { headers: ADMIN },
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      error: { code: "SHELTER_NOT_FOUND" },
    });
  });
});

describe("POST /api/v1/admin/checkins/:checkinId/checkout", () => {
  const checkout = (
    checkinId: string,
    headers: Record<string, string> = ADMIN,
  ) =>
    app.request(`/api/v1/admin/checkins/${checkinId}/checkout`, {
      method: "POST",
      headers,
    });

  it("管理者トークンがなければ 401 で、チェックアウトされない", async () => {
    const { checkin } = await checkIn(S.gymnasium);
    const res = await checkout(checkin.id, {});
    expect(res.status).toBe(401);
    const [row] = await db
      .select()
      .from(checkins)
      .where(eq(checkins.id, checkin.id));
    expect(row?.checkedOutAt).toBeNull();
  });

  it("世帯に関係なくチェックアウトでき、更新後のチェックインを返す", async () => {
    const { checkin } = await checkIn(S.gymnasium);
    const res = await checkout(checkin.id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: checkin.id,
      checkedOutAt: expect.any(String),
    });
  });

  it("2回目は 409 NOT_CHECKED_IN", async () => {
    const { checkin } = await checkIn(S.gymnasium);
    await checkout(checkin.id);
    const res = await checkout(checkin.id);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "NOT_CHECKED_IN" },
    });
  });

  it("存在しなければ 404 CHECKIN_NOT_FOUND", async () => {
    const res = await checkout(MISSING_ID);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      error: { code: "CHECKIN_NOT_FOUND" },
    });
  });
});

describe("POST /api/v1/admin/shelters/:shelterId/checkins（代理チェックイン）", () => {
  type ProxyItem = {
    user: {
      id: string;
      name: string;
      householdId: string;
      gender: string | null;
      birthYearMonth: string | null;
      careNeeds: string[] | null;
      careNeedsOther: string | null;
      ageGroup: string | null;
    };
    checkin: {
      id: string;
      userId: string;
      shelterId: string;
      disasterId: string;
      checkedInAt: string;
      checkedOutAt: string | null;
    };
  };
  type ProxyBody = { householdId: string; items: ProxyItem[] };

  const proxyCheckIn = (
    body: unknown,
    shelterId: string = S.gymnasium,
    headers: Record<string, string> = ADMIN,
  ) =>
    app.request(`/api/v1/admin/shelters/${shelterId}/checkins`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const occupancy = async (shelterId = S.gymnasium) => {
    const res = await app.request(`/api/v1/shelters/${shelterId}`);
    return ((await res.json()) as { currentOccupancy: number })
      .currentOccupancy;
  };

  const countRows = async () => ({
    households: (await db.select().from(households)).length,
    users: (await db.select().from(users)).length,
    checkins: (await db.select().from(checkins)).length,
  });

  it("単身の人を登録し、端末を持たない利用者と admin のチェックインを作る", async () => {
    const before = await occupancy();
    const res = await proxyCheckIn({ members: [{ name: "  鈴木一郎  " }] });
    expect(res.status).toBe(201);
    const body = (await res.json()) as ProxyBody;
    expect(body.items).toHaveLength(1);
    const [item] = body.items;
    expect(item).toEqual({
      user: {
        id: expect.any(String),
        name: "鈴木一郎",
        householdId: body.householdId,
        gender: null,
        birthYearMonth: null,
        careNeeds: null,
        careNeedsOther: null,
        ageGroup: null,
      },
      checkin: {
        id: expect.any(String),
        userId: item?.user.id,
        shelterId: S.gymnasium,
        disasterId: SEED_IDS.disaster,
        checkedInAt: expect.any(String),
        checkedOutAt: null,
      },
    });

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, item?.user.id ?? ""));
    expect(user).toMatchObject({
      householdId: body.householdId,
      hasDevice: false,
      deviceTokenHash: null,
    });
    const [checkin] = await db
      .select()
      .from(checkins)
      .where(eq(checkins.id, item?.checkin.id ?? ""));
    expect(checkin).toMatchObject({
      registeredBy: "admin",
      checkedOutAt: null,
    });
    expect(await occupancy()).toBe(before + 1);
  });

  it("グループを1つの新しい世帯にまとめ、リクエストの順に返す", async () => {
    const existing = await createUser(db);
    const before = await countRows();
    const res = await proxyCheckIn({
      members: [{ name: "山田太郎" }, { name: "山田花子" }, {}],
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as ProxyBody;
    expect(body.items.map((i) => i.user.name)).toEqual([
      "山田太郎",
      "山田花子",
      checkinService.UNNAMED_MEMBER_NAME,
    ]);
    expect(body.householdId).not.toBe(existing.householdId);
    expect(new Set(body.items.map((i) => i.user.householdId))).toEqual(
      new Set([body.householdId]),
    );
    // 3人が同じ時刻にチェックインする
    expect(new Set(body.items.map((i) => i.checkin.checkedInAt)).size).toBe(1);

    expect(await countRows()).toEqual({
      households: before.households + 1,
      users: before.users + 3,
      checkins: before.checkins + 3,
    });
    const members = await db
      .select()
      .from(users)
      .where(eq(users.householdId, body.householdId));
    expect(members).toHaveLength(3);
    expect(members.every((m) => !m.hasDevice && !m.deviceTokenHash)).toBe(true);
    const rows = await db
      .select()
      .from(checkins)
      .where(
        inArray(
          checkins.id,
          body.items.map((i) => i.checkin.id),
        ),
      );
    expect(rows.map((r) => r.registeredBy)).toEqual([
      "admin",
      "admin",
      "admin",
    ]);
  });

  it.each([
    ["省略", {}],
    ["null", { name: null }],
    ["空白だけ", { name: "   " }],
  ])("名前が%sなら「名前未入力」で登録する", async (_, member) => {
    const res = await proxyCheckIn({ members: [member] });
    expect(res.status).toBe(201);
    const body = (await res.json()) as ProxyBody;
    expect(body.items[0]?.user.name).toBe("名前未入力");
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, body.items[0]?.user.id ?? ""));
    expect(user?.name).toBe("名前未入力");
  });

  it("メンバーごとの属性を保存し、年齢区分を付けて返す", async () => {
    // 今月生まれは、いつテストを流しても乳幼児になる
    const thisMonth = currentYearMonth();
    const res = await proxyCheckIn({
      members: [
        {
          gender: "male",
          birthYearMonth: "1948-02",
          careNeeds: ["mobility", "other"],
          careNeedsOther: "ペースメーカーを使用",
        },
        { gender: "female", birthYearMonth: thisMonth, careNeeds: [] },
        { careNeeds: null },
      ],
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as ProxyBody;
    expect(body.items.map((i) => i.user)).toEqual([
      expect.objectContaining({
        gender: "male",
        birthYearMonth: "1948-02",
        careNeeds: ["mobility", "other"],
        careNeedsOther: "ペースメーカーを使用",
        ageGroup: "elderly",
      }),
      expect.objectContaining({
        gender: "female",
        birthYearMonth: thisMonth,
        careNeeds: [],
        careNeedsOther: null,
        ageGroup: "infant",
      }),
      expect.objectContaining({
        gender: null,
        birthYearMonth: null,
        careNeeds: null,
        careNeedsOther: null,
        ageGroup: null,
      }),
    ]);
    const [saved] = await db
      .select()
      .from(users)
      .where(eq(users.id, body.items[0]?.user.id ?? ""));
    expect(saved).toMatchObject({
      gender: "male",
      birthYearMonth: "1948-02",
      careNeeds: ["mobility", "other"],
      careNeedsOther: "ペースメーカーを使用",
    });
  });

  it("避難者一覧と属性別の人数に反映される", async () => {
    const res = await proxyCheckIn({
      members: [
        { name: "高齢者", birthYearMonth: "1948-02", careNeeds: ["mobility"] },
        { gender: "female" },
      ],
    });
    const body = (await res.json()) as ProxyBody;

    const list = await app.request(
      `/api/v1/admin/shelters/${S.gymnasium}/checkins?status=active`,
      { headers: ADMIN },
    );
    const listed = (await list.json()) as { items: { id: string }[] };
    expect(listed.items.map((i) => i.id)).toEqual(
      expect.arrayContaining(body.items.map((i) => i.checkin.id)),
    );

    const summary = await app.request(
      `/api/v1/admin/shelters/${S.gymnasium}/checkins/summary`,
      { headers: ADMIN },
    );
    expect(await summary.json()).toMatchObject({
      total: 2,
      byAgeGroup: { elderly: 1, unknown: 1 },
      byGender: { female: 1, unknown: 1 },
      byCareNeed: { mobility: 1 },
      withCareNeeds: 1,
      careNeedsUnknown: 1,
    });
  });

  it("代理チェックアウトで現在人数から外れる", async () => {
    const res = await proxyCheckIn({ members: [{}] });
    const body = (await res.json()) as ProxyBody;
    const before = await occupancy();
    const out = await app.request(
      `/api/v1/admin/checkins/${body.items[0]?.checkin.id}/checkout`,
      { method: "POST", headers: ADMIN },
    );
    expect(out.status).toBe(200);
    expect(await occupancy()).toBe(before - 1);
  });

  it("利用者アプリのチェックインは registered_by = user で記録する", async () => {
    const owner = await createUser(db);
    const res = await app.request(`/api/v1/shelters/${S.gymnasium}/checkins`, {
      method: "POST",
      headers: { ...asUser(owner.id), "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(201);
    const [row] = await db
      .select()
      .from(checkins)
      .where(eq(checkins.userId, owner.id));
    expect(row?.registeredBy).toBe("user");
  });

  it("管理者トークンがなければ 401 で、何も作らない", async () => {
    const before = await countRows();
    const res = await proxyCheckIn({ members: [{}] }, S.gymnasium, {});
    expect(res.status).toBe(401);
    expect(await countRows()).toEqual(before);
  });

  it("存在しない避難所は 404 SHELTER_NOT_FOUND で、何も作らない", async () => {
    const before = await countRows();
    const res = await proxyCheckIn({ members: [{}] }, MISSING_ID);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      error: { code: "SHELTER_NOT_FOUND" },
    });
    expect(await countRows()).toEqual(before);
  });

  it("activeな災害がなければ 409 NO_ACTIVE_DISASTER で、何も作らない", async () => {
    await db
      .update(disasters)
      .set({ status: "closed", endedAt: new Date() })
      .where(eq(disasters.id, SEED_IDS.disaster));
    const before = await countRows();
    const res = await proxyCheckIn({ members: [{}] });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "NO_ACTIVE_DISASTER" },
    });
    expect(await countRows()).toEqual(before);
  });

  it("保存済みの careNeeds がないので、careNeedsOther だけでは 400 で、何も作らない", async () => {
    const before = await countRows();
    const res = await proxyCheckIn({
      members: [{}, { careNeedsOther: "透析" }],
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: {
        code: "INVALID_REQUEST",
        details: { issues: [{ path: "members.1.careNeedsOther" }] },
      },
    });
    // Route の検証を通らない呼び方でも、Service が弾く
    await expect(
      checkinService.proxyCheckIn(S.gymnasium, [
        {},
        { careNeedsOther: "透析" },
      ]),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(await countRows()).toEqual(before);
  });

  it("災害の終了は進行中の代理チェックインを待ち、そのチェックインも閉じる", async () => {
    const operations: Promise<unknown>[] = [];
    try {
      await db.transaction(async (tx) => {
        // チェックインの INSERT（避難所への外部キーの確認）を止める。
        // 代理チェックインはその前に active な災害を FOR SHARE で読んでいる
        await tx
          .select()
          .from(shelters)
          .where(eq(shelters.id, S.gymnasium))
          .for("update");
        operations.push(
          Promise.resolve(proxyCheckIn({ members: [{}, {}] })).then((res) => {
            expect(res.status).toBe(201);
          }),
        );
        await waitForBlockedQuery('insert into "checkins"%');
        operations.push(closeDisaster(SEED_IDS.disaster));
        await waitForBlockedQuery('update "disasters"%');
      });
    } finally {
      await Promise.all(operations);
    }
    const [disaster] = await db
      .select()
      .from(disasters)
      .where(eq(disasters.id, SEED_IDS.disaster));
    expect(disaster?.status).toBe("closed");
    const rows = await db
      .select()
      .from(checkins)
      .where(eq(checkins.registeredBy, "admin"));
    expect(rows).toHaveLength(2);
    expect(
      rows.every(
        (r) => r.checkedOutAt?.getTime() === disaster?.endedAt?.getTime(),
      ),
    ).toBe(true);
  });
});

async function waitForBlockedQuery(pattern: string) {
  await vi.waitFor(async () => {
    const { rows } = await db.execute(sql`
      select pid from pg_stat_activity
      where wait_event_type = 'Lock' and query like ${pattern}
    `);
    expect(rows).not.toHaveLength(0);
  });
}
