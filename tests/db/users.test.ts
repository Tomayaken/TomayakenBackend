import { count, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { app } from "../../src/app.js";
import { households, users } from "../../src/db/schema.js";
import { hashDeviceToken } from "../../src/lib/device-token.js";
import * as userService from "../../src/services/user-service.js";
import { createUser } from "./fixtures.js";
import { testDb } from "./helpers.js";

const db = testDb();
const USER_ID = "01a19fe0-339a-77ad-8adf-2fd52c8110fa";
const emptyAttributes = {
  gender: null,
  birthYearMonth: null,
  careNeeds: null,
  careNeedsOther: null,
  ageGroup: null,
};

async function countRows() {
  const [h] = await db.select({ n: count() }).from(households);
  const [u] = await db.select({ n: count() }).from(users);
  return { households: h?.n, users: u?.n };
}

/** 登録して、利用者と端末トークンを返す */
async function register(id = USER_ID, name = "山田太郎") {
  const { user, deviceToken } = await userService.putUser(id, name);
  if (!deviceToken) throw new Error("no device token");
  return { user, deviceToken };
}

function putUser(userId: string, name: string, deviceToken?: string) {
  return app.request(`/api/v1/users/${userId}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...(deviceToken ? { Authorization: `Bearer ${deviceToken}` } : {}),
    },
    body: JSON.stringify({ name }),
  });
}

function withToken(deviceToken: string, init: RequestInit = {}): RequestInit {
  return {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${deviceToken}`,
      ...init.headers,
    },
  };
}

describe("userService.putUser", () => {
  it("初回はその利用者だけの世帯を作り、端末トークンを返す", async () => {
    const { user, deviceToken } = await register();
    expect(user).toMatchObject({ id: USER_ID, name: "山田太郎" });
    expect(deviceToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await countRows()).toEqual({ households: 1, users: 1 });
    expect((await userService.getHousehold(user)).members).toEqual([
      { id: USER_ID, name: "山田太郎", hasDevice: true, ...emptyAttributes },
    ]);
  });

  it("端末トークンはハッシュだけを保存する", async () => {
    const { deviceToken } = await register();
    const [row] = await db.select().from(users).where(eq(users.id, USER_ID));
    expect(row?.deviceTokenHash).toBe(hashDeviceToken(deviceToken));
    expect(row?.deviceTokenHash).not.toContain(deviceToken);
  });

  it("2回目は端末トークンがあれば名前だけを更新し、世帯は変えない。トークンは返さない", async () => {
    const first = await register();
    const second = await userService.putUser(
      USER_ID,
      "山田 太郎",
      {},
      first.deviceToken,
    );
    expect(second).toEqual({
      user: {
        id: USER_ID,
        name: "山田 太郎",
        householdId: first.user.householdId,
        ...emptyAttributes,
      },
    });
    expect(await countRows()).toEqual({ households: 1, users: 1 });
  });

  it.each([
    ["端末トークンがない", undefined],
    ["端末トークンが違う", "wrong-token"],
  ])(
    "登録済みのIDで%sなら UNAUTHORIZED で、名前を変えない",
    async (_, token) => {
      await register();
      await expect(
        userService.putUser(USER_ID, "乗っ取り", {}, token),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      const [row] = await db.select().from(users).where(eq(users.id, USER_ID));
      expect(row?.name).toBe("山田太郎");
    },
  );

  it("別の利用者の端末トークンでは更新できない", async () => {
    await register();
    const other = await register(
      "01a19fe0-339a-77ad-8adf-000000000002",
      "他人",
    );
    await expect(
      userService.putUser(USER_ID, "乗っ取り", {}, other.deviceToken),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("端末を持たない家族のIDは FORBIDDEN で、名前も世帯も変えない", async () => {
    const { user: me } = await register();
    const member = await userService.addHouseholdMember(me, "山田花子");

    await expect(userService.putUser(member.id, "偽名")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    expect((await userService.getHousehold(me)).members).toEqual([
      { id: USER_ID, name: "山田太郎", hasDevice: true, ...emptyAttributes },
      { id: member.id, name: "山田花子", hasDevice: false, ...emptyAttributes },
    ]);
    expect(await countRows()).toEqual({ households: 1, users: 2 });
  });

  it("同じIDで同時に登録しても、利用者と世帯は1つずつで、端末トークンを受け取るのは1つだけ", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) =>
        userService.putUser(USER_ID, `名前${i}`),
      ),
    );
    const registered = results.filter((r) => r.status === "fulfilled");
    expect(registered).toHaveLength(1);
    for (const r of results) {
      if (r.status === "rejected") {
        expect(r.reason).toMatchObject({ code: "UNAUTHORIZED" });
      }
    }
    expect(await countRows()).toEqual({ households: 1, users: 1 });
  });
});

describe("userService の世帯", () => {
  it("家族を追加すると、同じ世帯のメンバーとして登録順に返る", async () => {
    const { user: me } = await register();
    const member = await userService.addHouseholdMember(me, "山田花子");
    expect(member).toMatchObject({
      name: "山田花子",
      householdId: me.householdId,
    });
    expect(member.id).not.toBe(USER_ID);

    // 別の世帯の人は含まれない
    await createUser(db, { name: "別の世帯" });

    expect(await userService.getHousehold(me)).toEqual({
      id: me.householdId,
      members: [
        { id: USER_ID, name: "山田太郎", hasDevice: true, ...emptyAttributes },
        {
          id: member.id,
          name: "山田花子",
          hasDevice: false,
          ...emptyAttributes,
        },
      ],
    });
  });
});

describe("PUT /api/v1/users/:userId", () => {
  it("トークンなしで登録でき、201 で登録後の利用者と端末トークンを返す", async () => {
    const res = await putUser(USER_ID, "  山田太郎  ");
    expect(res.status).toBe(201);
    // 内部の項目（hasDevice・deviceTokenHash）は返さない
    expect(Object.keys((await res.json()) as object).sort()).toEqual([
      "ageGroup",
      "birthYearMonth",
      "careNeeds",
      "careNeedsOther",
      "deviceToken",
      "gender",
      "householdId",
      "id",
      "name",
    ]);
  });

  it("登録済みのIDは、端末トークンを付ければ 200 で更新できる", async () => {
    const created = await putUser(USER_ID, "山田太郎");
    const { deviceToken } = (await created.json()) as { deviceToken: string };
    const res = await putUser(USER_ID, "山田 太郎", deviceToken);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe("山田 太郎");
    expect(body).not.toHaveProperty("deviceToken");
  });

  it("登録済みのIDに端末トークンなしで送ると 401 UNAUTHORIZED", async () => {
    await putUser(USER_ID, "山田太郎");
    const res = await putUser(USER_ID, "乗っ取り");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });

  it("端末を持たない家族のIDなら 403 FORBIDDEN", async () => {
    const { user: me } = await register();
    const member = await userService.addHouseholdMember(me, "山田花子");
    const res = await putUser(member.id, "偽名");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
  });
});

describe("世帯の API（登録 → 家族の追加 → 世帯の取得）", () => {
  it("一連で動く", async () => {
    const created = await putUser(USER_ID, "山田太郎");
    const { deviceToken } = (await created.json()) as { deviceToken: string };

    const added = await app.request(
      "/api/v1/me/household/members",
      withToken(deviceToken, {
        method: "POST",
        body: JSON.stringify({ name: "山田花子" }),
      }),
    );
    expect(added.status).toBe(201);
    const member = (await added.json()) as { id: string; householdId: string };

    const res = await app.request(
      "/api/v1/me/household",
      withToken(deviceToken),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: member.householdId,
      members: [
        { id: USER_ID, name: "山田太郎", hasDevice: true, ...emptyAttributes },
        {
          id: member.id,
          name: "山田花子",
          hasDevice: false,
          ...emptyAttributes,
        },
      ],
    });
  });

  it("家族の名前が空なら INVALID_REQUEST", async () => {
    const { deviceToken } = await register();
    const res = await app.request(
      "/api/v1/me/household/members",
      withToken(deviceToken, {
        method: "POST",
        body: JSON.stringify({ name: " " }),
      }),
    );
    expect(res.status).toBe(400);
  });
});

describe("利用者の認証（端末トークン）", () => {
  it("トークンがなければ UNAUTHORIZED", async () => {
    const res = await app.request("/api/v1/me/household");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });

  it("どの利用者のものでもないトークンなら UNAUTHORIZED", async () => {
    await register();
    const res = await app.request(
      "/api/v1/me/household",
      withToken("not-a-registered-token"),
    );
    expect(res.status).toBe(401);
  });

  it("利用者IDをトークンの代わりに送っても UNAUTHORIZED", async () => {
    await register();
    const res = await app.request("/api/v1/me/household", withToken(USER_ID));
    expect(res.status).toBe(401);
  });

  it("登録したときの端末トークンなら認証を通過する", async () => {
    const { deviceToken } = await register();
    const res = await app.request(
      "/api/v1/me/household",
      withToken(deviceToken),
    );
    expect(res.status).toBe(200);
  });
});
