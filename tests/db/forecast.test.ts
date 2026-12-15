import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app.js";
import {
  checkins,
  disasters,
  shelterSupplies,
  shelters,
  supplies,
  userLocationPoints,
} from "../../src/db/schema.js";
import { SEED_IDS, seed } from "../../src/db/seed.js";
import { currentYearMonth } from "../../src/lib/age-group.js";
import type { LocationPoint } from "../../src/lib/arrival-forecast.js";
import { destinationPoint, type LatLng } from "../../src/lib/geo.js";
import { ADMIN_AUTH } from "../admin-auth.js";
import { track } from "../forecast-helpers.js";
import { asUser, createCheckin, createUser } from "./fixtures.js";
import { PG_ERROR, pgErrorCode, testDb } from "./helpers.js";

const db = testDb();
const S = SEED_IDS.shelters;
const P = SEED_IDS.supplies;
const MISSING_ID = "01a19fe0-0000-7000-8000-000000000000";
const ADULT = "1990-01";

let SCHOOL: LatLng;

beforeEach(async () => {
  await seed(db);
  const [school] = await db
    .select()
    .from(shelters)
    .where(eq(shelters.id, S.elementarySchool));
  if (!school) throw new Error("seed has no school");
  SCHOOL = school;
});

const minutesFromNow = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

function toInput(points: LocationPoint[]) {
  return points.map((p) => ({
    latitude: p.latitude,
    longitude: p.longitude,
    accuracy: p.accuracy,
    recordedAt: p.recordedAt.toISOString(),
  }));
}

function postLocations(userId: string, body: unknown) {
  return app.request("/api/v1/me/locations", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...asUser(userId) },
    body: JSON.stringify(body),
  });
}

/** 第一小学校の東 1km から、時速4kmで西（第一小学校）へ15分歩いてきた履歴 */
function walkingToSchool() {
  return toInput(
    track({
      end: destinationPoint(SCHOOL, 90, 1000),
      bearing: 270,
      speedKmh: 4,
      fromAgo: 14,
      now: new Date(),
    }),
  );
}

async function activeDisasterId() {
  const [row] = await db
    .select()
    .from(disasters)
    .where(eq(disasters.status, "active"));
  if (!row) throw new Error("no active disaster");
  return row.id;
}

async function closeActiveDisaster() {
  await db
    .update(disasters)
    .set({ status: "closed", endedAt: new Date() })
    .where(eq(disasters.status, "active"));
}

function getAdmin(path: string) {
  return app.request(`/api/v1/admin/forecast/${path}`, {
    headers: ADMIN_AUTH,
  });
}

describe("POST /me/locations", () => {
  it("使えない点を捨てて保存し、申告先を紐づけ、その利用者の60分より古い点を消す", async () => {
    const user = await createUser(db);
    const other = await createUser(db);
    const old = {
      latitude: 35.68,
      longitude: 139.76,
      accuracy: 10,
      recordedAt: new Date(Date.now() - 70 * 60_000),
    };
    await db.insert(userLocationPoints).values([
      { ...old, userId: user.id },
      { ...old, userId: other.id },
    ]);

    const point = { latitude: 35.68, longitude: 139.76, accuracy: 20 };
    const res = await postLocations(user.id, {
      declaredShelterId: S.communityCenter,
      points: [
        { ...point, recordedAt: minutesFromNow(-1), speed: 1.2, heading: 90 },
        { ...point, accuracy: 100, recordedAt: minutesFromNow(-2) },
        { ...point, accuracy: 101, recordedAt: minutesFromNow(-3) },
        { ...point, isMocked: true, recordedAt: minutesFromNow(-4) },
        { ...point, recordedAt: minutesFromNow(10) },
        { ...point, recordedAt: minutesFromNow(-61) },
      ],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tracking: true, acceptedCount: 2 });

    const mine = await db
      .select()
      .from(userLocationPoints)
      .where(eq(userLocationPoints.userId, user.id));
    expect(mine).toHaveLength(2);
    expect(mine.every((p) => p.declaredShelterId === S.communityCenter)).toBe(
      true,
    );
    expect(mine.map((p) => p.accuracy).sort()).toEqual([100, 20]);
    expect(mine.find((p) => p.accuracy === 20)).toMatchObject({
      speed: 1.2,
      heading: 90,
    });
    // ほかの利用者の古い点は、その利用者が送るまで残る
    const others = await db
      .select()
      .from(userLocationPoints)
      .where(eq(userLocationPoints.userId, other.id));
    expect(others).toHaveLength(1);
  });

  it("申告がなければ declared_shelter_id は null。点がすべて捨てられても tracking: true", async () => {
    const user = await createUser(db);
    const res = await postLocations(user.id, {
      declaredShelterId: null,
      points: [
        {
          latitude: 35.68,
          longitude: 139.76,
          accuracy: 200,
          recordedAt: minutesFromNow(-1),
        },
      ],
    });
    expect(await res.json()).toEqual({ tracking: true, acceptedCount: 0 });
    const ok = await postLocations(user.id, { points: walkingToSchool() });
    expect(await ok.json()).toEqual({ tracking: true, acceptedCount: 8 });
    const rows = await db.select().from(userLocationPoints);
    expect(rows.every((p) => p.declaredShelterId === null)).toBe(true);
  });

  it("iOS の無効値（-1）があっても400にせず、速さ・向きは null、精度が無効な点は捨てる", async () => {
    const user = await createUser(db);
    const point = { latitude: 35.68, longitude: 139.76 };
    const res = await postLocations(user.id, {
      points: [
        {
          ...point,
          accuracy: 15,
          speed: -1,
          heading: -1,
          recordedAt: minutesFromNow(-1),
        },
        { ...point, accuracy: -1, recordedAt: minutesFromNow(-2) },
      ],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tracking: true, acceptedCount: 1 });
    const [row] = await db.select().from(userLocationPoints);
    expect(row).toMatchObject({ accuracy: 15, speed: null, heading: null });
  });

  it("端末の時計が数分進んでいても、5分先までの点は保存する", async () => {
    const user = await createUser(db);
    const point = { latitude: 35.68, longitude: 139.76, accuracy: 10 };
    const res = await postLocations(user.id, {
      points: [
        { ...point, recordedAt: minutesFromNow(3) },
        { ...point, recordedAt: minutesFromNow(10) },
      ],
    });
    expect(await res.json()).toEqual({ tracking: true, acceptedCount: 1 });
  });

  it("本人が滞在中なら保存せず tracking: false", async () => {
    const user = await createUser(db);
    await createCheckin(db, {
      disasterId: await activeDisasterId(),
      userId: user.id,
      shelterId: S.gymnasium,
    });
    const res = await postLocations(user.id, { points: walkingToSchool() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tracking: false, acceptedCount: 0 });
    expect(await db.select().from(userLocationPoints)).toHaveLength(0);
  });

  it("activeな災害がなければ保存せず tracking: false", async () => {
    await closeActiveDisaster();
    const user = await createUser(db);
    const res = await postLocations(user.id, { points: walkingToSchool() });
    expect(await res.json()).toEqual({ tracking: false, acceptedCount: 0 });
    expect(await db.select().from(userLocationPoints)).toHaveLength(0);
  });

  it("存在しない申告先は SHELTER_NOT_FOUND", async () => {
    const user = await createUser(db);
    const res = await postLocations(user.id, {
      declaredShelterId: MISSING_ID,
      points: walkingToSchool(),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      error: { code: "SHELTER_NOT_FOUND" },
    });
  });

  it.each([
    ["点がない", { points: [] }],
    [
      "点が100件を超える",
      {
        points: Array.from({ length: 101 }, () => ({
          latitude: 35.68,
          longitude: 139.76,
          accuracy: 10,
          recordedAt: minutesFromNow(-1),
        })),
      },
    ],
    [
      "進行方向が360以上",
      {
        points: [
          {
            latitude: 35.68,
            longitude: 139.76,
            accuracy: 10,
            heading: 360,
            recordedAt: minutesFromNow(-1),
          },
        ],
      },
    ],
    [
      "緯度が範囲外",
      {
        points: [
          {
            latitude: 91,
            longitude: 139.76,
            accuracy: 10,
            recordedAt: minutesFromNow(-1),
          },
        ],
      },
    ],
    [
      "測位日時がない",
      { points: [{ latitude: 35.68, longitude: 139.76, accuracy: 10 }] },
    ],
  ])("入力が不正なら INVALID_REQUEST（%s）", async (_, body) => {
    const user = await createUser(db);
    const res = await postLocations(user.id, body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "INVALID_REQUEST" },
    });
  });
});

describe("災害の終了", () => {
  it("位置の履歴をすべて削除する", async () => {
    const a = await createUser(db);
    const b = await createUser(db);
    expect(
      (await postLocations(a.id, { points: walkingToSchool() })).status,
    ).toBe(200);
    expect(
      (await postLocations(b.id, { points: walkingToSchool() })).status,
    ).toBe(200);
    expect(await db.select().from(userLocationPoints)).toHaveLength(16);

    const res = await app.request(
      `/api/v1/admin/disasters/${await activeDisasterId()}/close`,
      { method: "POST", headers: ADMIN_AUTH },
    );
    expect(res.status).toBe(200);
    expect(await db.select().from(userLocationPoints)).toHaveLength(0);
  });
});

describe("チェックイン時の was_forecasted", () => {
  function enter(actor: string, shelterId: string, userIds?: string[]) {
    return app.request(`/api/v1/shelters/${shelterId}/checkins`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...asUser(actor) },
      body: JSON.stringify({ userIds }),
    });
  }

  async function recorded(userId: string) {
    const [row] = await db
      .select()
      .from(checkins)
      .where(eq(checkins.userId, userId));
    return row;
  }

  it("向かっていた避難所にチェックインすると、世帯の対象メンバー全員が true", async () => {
    const owner = await createUser(db);
    const family = await createUser(db, {
      householdId: owner.householdId,
      hasDevice: false,
    });
    await postLocations(owner.id, { points: walkingToSchool() });
    const res = await enter(owner.id, S.elementarySchool, [
      owner.id,
      family.id,
    ]);
    expect(res.status).toBe(201);
    expect(await recorded(owner.id)).toMatchObject({
      wasForecasted: true,
      registeredBy: "user",
    });
    expect(await recorded(family.id)).toMatchObject({ wasForecasted: true });
  });

  it("チェックインした人の位置の履歴を消し、チェックアウトしても予測に戻らない", async () => {
    const owner = await createUser(db);
    const family = await createUser(db, { householdId: owner.householdId });
    await postLocations(owner.id, { points: walkingToSchool() });
    await postLocations(family.id, { points: walkingToSchool() });

    // owner だけチェックインする。family の点は残る
    const res = await enter(owner.id, S.elementarySchool);
    expect(res.status).toBe(201);
    const remaining = await db.select().from(userLocationPoints);
    expect(remaining.every((p) => p.userId === family.id)).toBe(true);
    expect(remaining).toHaveLength(8);

    // owner がチェックアウトしても、チェックイン前の点で予測に戻らない
    const { items } = await res.json();
    expect(
      (
        await app.request(`/api/v1/checkins/${items[0].id}/checkout`, {
          method: "POST",
          headers: asUser(owner.id),
        })
      ).status,
    ).toBe(200);
    await enter(family.id, S.elementarySchool, [family.id]);
    const { byId } = await arrivals();
    expect(byId(S.elementarySchool).within180Min.observed).toBe(0);
    expect(await db.select().from(userLocationPoints)).toHaveLength(0);
  });

  it("予測と違う避難所にチェックインすれば false", async () => {
    const owner = await createUser(db);
    await postLocations(owner.id, { points: walkingToSchool() });
    expect((await enter(owner.id, S.gymnasium)).status).toBe(201);
    expect(await recorded(owner.id)).toMatchObject({ wasForecasted: false });
  });

  it("位置を送っていなければ false", async () => {
    const owner = await createUser(db);
    expect((await enter(owner.id, S.elementarySchool)).status).toBe(201);
    expect(await recorded(owner.id)).toMatchObject({ wasForecasted: false });
  });

  it("受付で初めて1点だけ送った直後のチェックインは false", async () => {
    const owner = await createUser(db);
    await postLocations(owner.id, {
      points: [
        {
          ...destinationPoint(SCHOOL, 0, 20),
          accuracy: 10,
          recordedAt: minutesFromNow(0),
        },
      ],
    });
    expect((await enter(owner.id, S.elementarySchool)).status).toBe(201);
    expect(await recorded(owner.id)).toMatchObject({ wasForecasted: false });
  });

  it("registered_by は user / admin 以外を入れられない", async () => {
    const user = await createUser(db);
    const error = await db
      .insert(checkins)
      .values({
        disasterId: await activeDisasterId(),
        userId: user.id,
        shelterId: S.gymnasium,
        checkedInAt: new Date(),
        registeredBy: "robot" as "user",
      })
      .catch((e: unknown) => e);
    expect(pgErrorCode(error)).toBe(PG_ERROR.CHECK_VIOLATION);
  });
});

type ArrivalItem = {
  shelter: { id: string; currentOccupancy: number };
  coverage: { rate: number; source: string; sampleSize: number };
  within30Min: { observed: number; estimated: number };
  within60Min: { observed: number; estimated: number };
  within180Min: { observed: number; estimated: number };
  byMethod: Record<string, number>;
};

async function arrivals() {
  const res = await getAdmin("arrivals");
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    disasterId: string | null;
    calculatedAt: string;
    items: ArrivalItem[];
  };
  const byId = (id: string) => {
    const item = body.items.find((i) => i.shelter.id === id);
    if (!item) throw new Error(`no item for ${id}`);
    return item;
  };
  return { body, byId };
}

describe("GET /admin/forecast/arrivals", () => {
  it("activeな災害がなければ disasterId: null で全避難所 0 人", async () => {
    await closeActiveDisaster();
    const { body } = await arrivals();
    expect(body.disasterId).toBeNull();
    expect(body.items).toHaveLength(3);
    for (const item of body.items) {
      expect(item).toMatchObject({
        coverage: { rate: 0.5, source: "default", sampleSize: 0 },
        within30Min: { observed: 0, estimated: 0 },
        within180Min: { observed: 0, estimated: 0 },
        byMethod: {
          nearby: 0,
          declared: 0,
          heading: 0,
          osHeading: 0,
          paused: 0,
        },
      });
    }
  });

  it("世帯の未チェックインのメンバー数を数え、複数の端末でも重複させない", async () => {
    const first = await createUser(db);
    const second = await createUser(db, { householdId: first.householdId });
    const family = await createUser(db, {
      householdId: first.householdId,
      hasDevice: false,
    });
    await postLocations(first.id, { points: walkingToSchool() });
    await postLocations(second.id, { points: walkingToSchool() });

    const { body, byId } = await arrivals();
    expect(body.disasterId).toBe(await activeDisasterId());
    // 1km × 1.3 ÷ 時速4km = 19.5分。チェックインの実績がないので初期値 0.5
    expect(byId(S.elementarySchool)).toEqual({
      shelter: {
        id: S.elementarySchool,
        name: "第一小学校",
        capacity: 500,
        currentOccupancy: 0,
        isOverCapacity: false,
      },
      coverage: { rate: 0.5, source: "default", sampleSize: 0 },
      within30Min: { observed: 3, estimated: 6 },
      within60Min: { observed: 3, estimated: 6 },
      within180Min: { observed: 3, estimated: 6 },
      byMethod: { nearby: 0, declared: 0, heading: 3, osHeading: 0, paused: 0 },
    });
    expect(byId(S.communityCenter).within180Min.observed).toBe(0);

    // 滞在中のメンバーは現在人数に入るので、予測には数えない
    await createCheckin(db, {
      disasterId: await activeDisasterId(),
      userId: family.id,
      shelterId: S.communityCenter,
    });
    const after = await arrivals();
    expect(after.byId(S.elementarySchool).within180Min).toEqual({
      observed: 2,
      estimated: 4,
    });
    expect(after.byId(S.communityCenter).shelter.currentOccupancy).toBe(1);
  });

  it("行き先の申告があれば declared として数える", async () => {
    const user = await createUser(db);
    await postLocations(user.id, {
      declaredShelterId: S.gymnasium,
      points: walkingToSchool(),
    });
    const { byId } = await arrivals();
    expect(byId(S.gymnasium).byMethod.declared).toBe(1);
    expect(byId(S.elementarySchool).within180Min.observed).toBe(0);
  });

  it("避難所の累計チェックインが10人以上ならその避難所の実測カバー率、未満なら全体の実測で補正する", async () => {
    const disasterId = await activeDisasterId();
    // 第一小学校に10人（うち4人が予測に入っていた、2人はチェックアウト済み）
    for (let i = 0; i < 10; i++) {
      const u = await createUser(db);
      await createCheckin(db, {
        disasterId,
        userId: u.id,
        shelterId: S.elementarySchool,
        wasForecasted: i < 4,
        checkedOutAt: i >= 8 ? new Date() : null,
      });
    }
    // 中央公民館に2人（予測に入っていた）
    for (let i = 0; i < 2; i++) {
      const u = await createUser(db);
      await createCheckin(db, {
        disasterId,
        userId: u.id,
        shelterId: S.communityCenter,
        wasForecasted: true,
      });
    }
    const walker = await createUser(db);
    await createUser(db, { householdId: walker.householdId, hasDevice: false });
    await createUser(db, { householdId: walker.householdId, hasDevice: false });
    await postLocations(walker.id, { points: walkingToSchool() });

    const { byId } = await arrivals();
    const school = byId(S.elementarySchool);
    expect(school.coverage).toEqual({
      rate: 0.4,
      source: "shelter",
      sampleSize: 10,
    });
    expect(school.within180Min).toEqual({ observed: 3, estimated: 8 });
    expect(school.shelter.currentOccupancy).toBe(8);
    // 全体 6 ÷ 12 = 0.5
    expect(byId(S.communityCenter).coverage).toEqual({
      rate: 0.5,
      source: "overall",
      sampleSize: 12,
    });
  });
});

type SupplyItem = {
  supply: { id: string; name: string; consumptionType: string };
  targetCount: number;
  currentStock: number;
  required: number;
  balance: number;
};

type SupplyBody = {
  disasterId: string | null;
  days: number;
  shelters: {
    shelter: { id: string; currentOccupancy: number };
    forecastArrivals: number;
    supplies: SupplyItem[];
  }[];
  transfers: {
    supply: { id: string; name: string; unit: string };
    fromShelter: { id: string; name: string };
    toShelter: { id: string; name: string };
    quantity: number;
    distanceMeters: number;
  }[];
};

async function supplyForecast(query = "") {
  const res = await getAdmin(`supplies${query}`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as SupplyBody;
  const item = (shelterId: string, supplyId: string) => {
    const shelter = body.shelters.find((s) => s.shelter.id === shelterId);
    const supply = shelter?.supplies.find((s) => s.supply.id === supplyId);
    if (!shelter || !supply) throw new Error("item not found");
    return { ...supply, shelter };
  };
  return { body, item };
}

describe("GET /admin/forecast/supplies", () => {
  it("activeな災害がなければ現在在庫をそのまま返し、移送の提案はない", async () => {
    await closeActiveDisaster();
    const { body, item } = await supplyForecast();
    expect(body.disasterId).toBeNull();
    expect(body.days).toBe(1);
    expect(item(S.gymnasium, P.water)).toMatchObject({
      targetCount: 0,
      currentStock: 1000,
      required: 0,
      balance: 1000,
      shelter: { forecastArrivals: 0, shelter: { currentOccupancy: 0 } },
    });
    expect(body.transfers).toEqual([]);
  });

  it("days が空なら省略と同じく 1 日", async () => {
    const { body } = await supplyForecast("?days=");
    expect(body.days).toBe(1);
  });

  it("滞在者と補正後の予測から必要量・過不足・属性補完・移送の提案を求める", async () => {
    const disasterId = await activeDisasterId();
    const infantBirth = currentYearMonth();
    // seed の乳児用ミルク（infant が対象・daily・1人6食）
    const milk = { id: P.infantMilk };

    // 中央公民館の滞在者10人: 受付の代理登録4人（乳幼児1・大人3）、
    // アプリ登録6人（乳幼児1・大人3・年齢未入力2）。半数が予測に入っていた
    const stayers: [string | null, "user" | "admin"][] = [
      [infantBirth, "admin"],
      [ADULT, "admin"],
      [ADULT, "admin"],
      [ADULT, "admin"],
      [infantBirth, "user"],
      [ADULT, "user"],
      [ADULT, "user"],
      [ADULT, "user"],
      [null, "user"],
      [null, "user"],
    ];
    for (const [index, [birthYearMonth, registeredBy]] of stayers.entries()) {
      const u = await createUser(db, { birthYearMonth });
      await createCheckin(db, {
        disasterId,
        userId: u.id,
        shelterId: S.communityCenter,
        registeredBy,
        wasForecasted: index % 2 === 0,
      });
    }
    await db
      .update(shelterSupplies)
      .set({ quantity: 10 })
      .where(eq(shelterSupplies.shelterId, S.communityCenter));

    // 第一小学校へ向かう3人世帯（大人2・乳幼児1）。全体のカバー率 0.5 で 6 人
    const walker = await createUser(db, { birthYearMonth: ADULT });
    await createUser(db, {
      householdId: walker.householdId,
      hasDevice: false,
      birthYearMonth: ADULT,
    });
    await createUser(db, {
      householdId: walker.householdId,
      hasDevice: false,
      birthYearMonth: infantBirth,
    });
    await postLocations(walker.id, { points: walkingToSchool() });

    const { body, item } = await supplyForecast("?days=2");
    expect(body.days).toBe(2);

    // 水（全員・daily・3本）: 第一小学校 6人 × 3 × 2日 = 36
    expect(item(S.elementarySchool, P.water)).toMatchObject({
      targetCount: 6,
      currentStock: 600,
      required: 36,
      balance: 564,
      shelter: { forecastArrivals: 6, shelter: { currentOccupancy: 0 } },
    });
    // 中央公民館 10人 × 3 × 2日 = 60、在庫10 → 50不足
    expect(item(S.communityCenter, P.water)).toMatchObject({
      targetCount: 10,
      currentStock: 10,
      required: 60,
      balance: -50,
    });
    // 毛布（per_person）は日数を掛けない
    expect(item(S.communityCenter, P.blanket)).toMatchObject({
      required: 10,
      balance: 0,
    });
    // ミルク: 中央公民館 = 確定2 + 未入力2 × (2 ÷ 8) = 2.5 → 3
    expect(item(S.communityCenter, milk.id)).toMatchObject({
      targetCount: 3,
      required: 36,
      balance: -36,
    });
    // 第一小学校 = 予測の確定1 + 上乗せ (6 - 3) × 全体の代理登録者の割合 (1 ÷ 4) = 1.75 → 2
    expect(item(S.elementarySchool, milk.id)).toMatchObject({
      targetCount: 2,
      required: 24,
    });

    // 中央公民館の水の不足は、近い第一小学校から引き当てる
    const water = body.transfers.filter((t) => t.supply.id === P.water);
    expect(water).toEqual([
      {
        supply: { id: P.water, name: "水", unit: "bottle" },
        fromShelter: { id: S.elementarySchool, name: "第一小学校" },
        toShelter: { id: S.communityCenter, name: "中央公民館" },
        quantity: 50,
        distanceMeters: expect.any(Number),
      },
    ]);
    expect(water[0]?.distanceMeters).toBeGreaterThan(1000);
    expect(water[0]?.distanceMeters).toBeLessThan(2000);
    // ミルクはどこにも余剰がないので移送の提案はない
    expect(body.transfers.some((t) => t.supply.id === milk.id)).toBe(false);
  });

  it("物資の対象属性は決められた値しか入れられない", async () => {
    const error = await db
      .insert(supplies)
      .values({
        name: "不正",
        unit: "piece",
        targetAgeGroups: ["baby" as "infant"],
      })
      .catch((e: unknown) => e);
    expect(pgErrorCode(error)).toBe(PG_ERROR.CHECK_VIOLATION);
  });
});
