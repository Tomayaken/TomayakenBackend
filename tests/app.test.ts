import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import { lambdaApp } from "../src/lambda.js";
import {
  createDevAdminKeys,
  signDevAdminToken,
} from "../src/lib/dev-admin-jwt.js";
import { openApiConfig } from "../src/openapi.js";
import { ADMIN_AUTH, adminToken } from "./admin-auth.js";

const USER_ID = "01a19fe0-339a-77ad-8adf-2fd52c8110fa";
const SHELTER_ID = "01a19fe0-339d-7651-b398-8ae97d2d07cb";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("OpenAPI", () => {
  it("全エンドポイントが operationId 付きで仕様に載る", () => {
    const doc = app.getOpenAPIDocument(openApiConfig);
    const ops = Object.values(doc.paths ?? {}).flatMap((path) =>
      Object.values(path as Record<string, { operationId?: string }>),
    );
    expect(ops).toHaveLength(23);
    expect(ops.every((op) => op.operationId)).toBe(true);
  });

  it("仕様のJSONとAPIドキュメントを配信する", async () => {
    expect((await app.request("/api/v1/openapi.json")).status).toBe(200);
    expect((await app.request("/api/v1/docs")).status).toBe(200);
  });
});

describe("共通のエラー形式", () => {
  it("存在しないパスは NOT_FOUND", async () => {
    const res = await app.request("/api/v1/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
  });

  it("検証エラーは INVALID_REQUEST と項目ごとの理由を返す", async () => {
    const res = await app.request(`/api/v1/users/${USER_ID}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "" }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: {
        code: "INVALID_REQUEST",
        details: { issues: [{ path: "name" }] },
      },
    });
  });

  it("クエリの範囲外も INVALID_REQUEST", async () => {
    const res = await app.request(
      "/api/v1/shelters/nearby?latitude=91&longitude=139.7",
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: {
        code: "INVALID_REQUEST",
        details: { issues: [{ path: "latitude" }] },
      },
    });
  });

  it("パスのIDがUUIDでなければ、DBに問い合わせる前に INVALID_REQUEST", async () => {
    const res = await app.request("/api/v1/shelters/not-a-uuid");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "INVALID_REQUEST" },
    });
  });

  it("未実装のエンドポイントは NOT_IMPLEMENTED", async () => {
    // 代理チェックイン（#19、優先度低）は最後まで未実装で残る見込みなので例に使う。
    // DBを使わずに 501 まで届く（管理者認証と入力の検証だけを通る）
    const res = await app.request(
      `/api/v1/admin/shelters/${SHELTER_ID}/checkins`,
      {
        method: "POST",
        headers: { ...ADMIN_AUTH, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "山田花子" }),
      },
    );
    expect(res.status).toBe(501);
    expect(await res.json()).toMatchObject({
      error: { code: "NOT_IMPLEMENTED" },
    });
  });
});

describe("近くの避難所（GET /shelters/nearby）", () => {
  it("緯度・経度が空なら INVALID_REQUEST（0 とみなさない）", async () => {
    const res = await app.request(
      "/api/v1/shelters/nearby?latitude=&longitude=",
    );
    expect(res.status).toBe(400);
  });

  it("緯度・経度が数値でなければ INVALID_REQUEST", async () => {
    const res = await app.request(
      "/api/v1/shelters/nearby?latitude=abc&longitude=139.76",
    );
    expect(res.status).toBe(400);
  });

  it("現在地がなければ INVALID_REQUEST", async () => {
    const res = await app.request("/api/v1/shelters/nearby");
    expect(res.status).toBe(400);
  });

  it("limit が上限を超えれば INVALID_REQUEST", async () => {
    const res = await app.request(
      "/api/v1/shelters/nearby?latitude=35.68&longitude=139.76&limit=21",
    );
    expect(res.status).toBe(400);
  });
});

describe("利用者の認証（端末トークン）", () => {
  it("ヘッダーがなければ UNAUTHORIZED", async () => {
    const res = await app.request("/api/v1/me/checkins");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });

  it("Bearer の形でなければ UNAUTHORIZED", async () => {
    const res = await app.request("/api/v1/me/checkins", {
      headers: { Authorization: "Token abc" },
    });
    expect(res.status).toBe(401);
  });

  // トークンの持ち主の確認はDBを使うので tests/db/users.test.ts で確かめる
});

describe("管理者の認証（JWT）", () => {
  // 認証を通れば、DBを使う前に入力の検証で 400 になる
  const postDisaster = (headers: Record<string, string>, env?: unknown) =>
    app.request(
      "/api/v1/admin/disasters",
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ name: " " }),
      },
      env,
    );
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  it("トークンがなければ UNAUTHORIZED", async () => {
    const res = await app.request("/api/v1/admin/disasters");
    expect(res.status).toBe(401);
  });

  it("JWT でなければ UNAUTHORIZED", async () => {
    expect((await postDisaster(bearer("wrong"))).status).toBe(401);
  });

  it("方式名が小文字（bearer）でも認証を通過する", async () => {
    const res = await postDisaster({
      Authorization: `bearer ${await adminToken()}`,
    });
    expect(res.status).toBe(400);
  });

  it("正しいアクセストークンなら認証を通過する", async () => {
    const res = await postDisaster(ADMIN_AUTH);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "INVALID_REQUEST" },
    });
  });

  it.each([
    ["ID トークン", { tokenUse: "id" }],
    ["発行元が違う", { issuer: "https://example.com/other" }],
    ["クライアントが違う", { clientId: "other-client" }],
    ["有効期限が切れている", { expiresIn: "-1m" }],
    ["有効期限がない", { expiresIn: null }],
  ])("%s なら UNAUTHORIZED", async (_, options) => {
    expect((await postDisaster(bearer(await adminToken(options)))).status).toBe(
      401,
    );
  });

  it("別の鍵で署名されていれば UNAUTHORIZED", async () => {
    const other = await createDevAdminKeys();
    const token = await signDevAdminToken(other.privateJwk);
    expect((await postDisaster(bearer(token))).status).toBe(401);
  });

  describe("本番（ADMIN_AUTH_MODE=apigw）", () => {
    // API Gateway の JWT オーソライザーが検証したクレームが、Lambda のイベントに入る。
    // Lambda のエントリポイント（src/lambda.ts）のアプリを通す
    const lambdaEnv = (claims?: Record<string, string>) => ({
      event: { requestContext: { authorizer: claims && { jwt: { claims } } } },
    });
    const postDisaster = (headers: Record<string, string>, env: unknown) =>
      lambdaApp.request(
        "/api/v1/admin/disasters",
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ name: " " }),
        },
        env,
      );

    it("存在しないパスは 404（エラーの形も同じ）", async () => {
      const res = await lambdaApp.request("/api/v1/nope", {}, lambdaEnv());
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
    });

    it("API Gateway が検証したアクセストークンなら通過する", async () => {
      vi.stubEnv("ADMIN_AUTH_MODE", "apigw");
      const res = await postDisaster(
        {},
        lambdaEnv({ token_use: "access", sub: "s-1", username: "operator" }),
      );
      expect(res.status).toBe(400);
    });

    it("API Gateway の検証を通っていなければ UNAUTHORIZED（ヘッダーの JWT は見ない）", async () => {
      vi.stubEnv("ADMIN_AUTH_MODE", "apigw");
      expect((await postDisaster(ADMIN_AUTH, lambdaEnv())).status).toBe(401);
    });

    it("ID トークンなら UNAUTHORIZED", async () => {
      vi.stubEnv("ADMIN_AUTH_MODE", "apigw");
      const res = await postDisaster(
        {},
        lambdaEnv({ token_use: "id", sub: "s-1", username: "operator" }),
      );
      expect(res.status).toBe(401);
    });
  });
});

// 属性の保存（#31）は仕様だけ先に定義している。DBを使わずに確かめられる範囲を見る
describe("利用者の属性（PUT /users/:userId）", () => {
  const putUser = (body: unknown) =>
    app.request(`/api/v1/users/${USER_ID}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  it.each([
    ["形式が YYYY-MM でない", "2024-5"],
    ["月が範囲外", "2024-13"],
    ["未来の年月", "9999-01"],
    ["1900年より前", "1899-12"],
  ])("生まれた年月が不正なら INVALID_REQUEST（%s）", async (_, value) => {
    const res = await putUser({ name: "山田太郎", birthYearMonth: value });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "INVALID_REQUEST" },
    });
  });

  it("性別が決められた値でなければ INVALID_REQUEST", async () => {
    const res = await putUser({ name: "山田太郎", gender: "unknown" });
    expect(res.status).toBe(400);
  });

  it.each([
    ["重複", { careNeeds: ["mobility", "mobility"] }],
    ["決められた値でない", { careNeeds: ["wheelchair"] }],
    [
      "other なしで自由記述",
      { careNeeds: ["mobility"], careNeedsOther: "ペースメーカー" },
    ],
    ["配慮なしで自由記述", { careNeeds: [], careNeedsOther: "ペースメーカー" }],
    [
      "自由記述が長すぎる",
      { careNeeds: ["other"], careNeedsOther: "あ".repeat(101) },
    ],
  ])("配慮の種類が不正なら INVALID_REQUEST（%s）", async (_, attributes) => {
    const res = await putUser({ name: "山田太郎", ...attributes });
    expect(res.status).toBe(400);
  });
});
