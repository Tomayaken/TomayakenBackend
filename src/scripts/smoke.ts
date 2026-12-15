/**
 * デプロイした環境に対して、主な API を順に呼んで動作を確かめる（スモークテスト）。
 *
 *   API_URL=https://…/api/v1 ADMIN_TOKEN=… npm run smoke
 *
 * ADMIN_TOKEN は管理者のアクセストークン（JWT）。staging・本番は Cognito でログインして受け取り
 * （docs/infrastructure.md「管理者の認証（Cognito）」）、ローカルは npm run admin:token で作る。
 *
 * 本番のデータをなるべく汚さないようにしている。
 * - 物資は入庫したのと同じ数だけ出庫して、在庫を元に戻す
 * - 作った利用者はチェックアウトまで済ませる（利用者と世帯の行は残る。名前は「スモークテスト」で始まる）
 * - active な災害は終了しない（seed で作った災害がそのまま使える前提）
 */
import { randomUUID } from "node:crypto";

const API_URL = process.env.API_URL?.replace(/\/$/, "");
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
if (!API_URL || !ADMIN_TOKEN) {
  console.error("API_URL と ADMIN_TOKEN を指定してください");
  process.exit(2);
}

type Options = {
  method?: string;
  body?: unknown;
  /** 利用者の端末トークン */
  userToken?: string;
  admin?: boolean;
  expect?: number;
};

let failed = 0;
const notImplemented: string[] = [];

// biome-ignore lint/suspicious/noExplicitAny: レスポンスの形は、このスクリプトの中で値を見て確かめる
async function call<T = any>(
  label: string,
  path: string,
  { method = "GET", body, userToken, admin, expect = 200 }: Options = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (userToken) headers.Authorization = `Bearer ${userToken}`;
  if (admin) headers.Authorization = `Bearer ${ADMIN_TOKEN}`;
  const started = performance.now();
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ms = Math.round(performance.now() - started);
  const text = await res.text();
  // まだ実装していないエンドポイントは 501 を返す（src/openapi.ts）。失敗には数えず、最後にまとめて出す
  if (res.status === 501) {
    notImplemented.push(label);
    console.log(`- 501 ${String(ms).padStart(5)}ms  ${label}（未実装）`);
    return undefined as T;
  }
  const ok = res.status === expect;
  if (!ok) failed++;
  console.log(
    `${ok ? "✓" : "✗"} ${String(res.status).padEnd(3)} ${String(ms).padStart(5)}ms  ${label}`,
  );
  if (!ok)
    console.log(
      `    期待 ${expect}: ${method} ${path}\n    ${text.slice(0, 300)}`,
    );
  return (text ? JSON.parse(text) : undefined) as T;
}

function check(label: string, condition: boolean, detail?: unknown) {
  if (!condition) failed++;
  console.log(`${condition ? "✓" : "✗"}              ${label}`);
  if (!condition && detail !== undefined) console.log("   ", detail);
}

// --- 公開 API ---
const shelters = await call("避難所の一覧", "/shelters");
const shelter = shelters.items?.[0];
check("避難所が 1 件以上ある", Boolean(shelter), shelters);
if (!shelter) process.exit(1);

await call(
  "近くの避難所",
  `/shelters/nearby?latitude=${shelter.latitude}&longitude=${shelter.longitude}&limit=3`,
);
await call("避難所の詳細", `/shelters/${shelter.id}`);
await call("存在しない避難所は 404", `/shelters/${randomUUID()}`, {
  expect: 404,
});
const active = await call("active な災害", "/disasters/active");
check("active な災害がある", Boolean(active.disaster), active);
const supplies = await call("避難所の物資", `/shelters/${shelter.id}/supplies`);
const supply = supplies.items?.[0];
check("物資が 1 件以上ある", Boolean(supply), supplies);

// --- 利用者: 登録 → 世帯 → チェックイン → チェックアウト ---
const userId = randomUUID();
await call("端末トークンなしは 401", "/me/household", { expect: 401 });
await call("登録されていないトークンは 401", "/me/household", {
  userToken: "not-a-registered-token",
  expect: 401,
});
const registered = await call("利用者の登録", `/users/${userId}`, {
  method: "PUT",
  body: { name: "スモークテスト 本人" },
  expect: 201,
});
const userToken: string | undefined = registered?.deviceToken;
check("登録で端末トークンを受け取った", Boolean(userToken), registered);
await call(
  "トークンなしで登録済みの利用者を更新すると 401",
  `/users/${userId}`,
  {
    method: "PUT",
    body: { name: "乗っ取り" },
    expect: 401,
  },
);
await call("トークンを付けて名前を更新", `/users/${userId}`, {
  method: "PUT",
  userToken,
  body: { name: "スモークテスト 本人" },
});
const member = await call("世帯に家族を追加", "/me/household/members", {
  method: "POST",
  userToken,
  body: { name: "スモークテスト 家族" },
  expect: 201,
});
const household = await call("自分の世帯", "/me/household", { userToken });
check("世帯は 2 人", household.members?.length === 2, household);

const checkins = await call(
  "本人と家族でチェックイン",
  `/shelters/${shelter.id}/checkins`,
  {
    method: "POST",
    userToken,
    body: { userIds: [userId, member.id] },
    expect: 201,
  },
);
if (checkins) {
  // 同じ避難所へのチェックインは、新しく作らず既存のものを返す（別の避難所なら 409）
  const again = await call(
    "同じ避難所にもう一度チェックイン",
    `/shelters/${shelter.id}/checkins`,
    { method: "POST", userToken, expect: 201 },
  );
  check(
    "既存のチェックインが返る",
    again?.items?.[0]?.id === checkins.items?.[0]?.id,
    again,
  );
}
const mine = await call("自分の世帯のチェックイン", "/me/checkins", {
  userToken,
});
if (checkins && mine) {
  check(
    "2 人とも滞在中",
    mine.items?.every((i: { checkin: unknown }) => i.checkin !== null) === true,
    mine,
  );
}
for (const c of checkins?.items ?? []) {
  await call("チェックアウト", `/checkins/${c.id}/checkout`, {
    method: "POST",
    userToken,
  });
}

// --- 管理者 ---
await call("管理者トークンなしは 401", "/admin/disasters", { expect: 401 });
await call("利用者の端末トークンでは管理者APIは 401", "/admin/disasters", {
  userToken,
  expect: 401,
});
await call("災害の一覧", "/admin/disasters", { admin: true });
const proxy = await call(
  "代理チェックイン",
  `/admin/shelters/${shelter.id}/checkins`,
  {
    method: "POST",
    admin: true,
    body: { members: [{ name: "スモークテスト 代理" }] },
    expect: 201,
  },
);
await call(
  "避難所の滞在者",
  `/admin/shelters/${shelter.id}/checkins?status=active`,
  { admin: true },
);
for (const { checkin } of proxy?.items ?? []) {
  await call("代理チェックアウト", `/admin/checkins/${checkin.id}/checkout`, {
    method: "POST",
    admin: true,
  });
}

if (supply) {
  const base = `/admin/shelters/${shelter.id}/supplies/${supply.id}`;
  const afterIn = await call("物資の入庫（+5）", `${base}/in`, {
    method: "POST",
    admin: true,
    body: { quantity: 5, note: "スモークテスト" },
  });
  check("在庫が 5 増えた", afterIn.quantity === supply.quantity + 5, afterIn);
  const afterOut = await call("物資の配布（-5）", `${base}/out`, {
    method: "POST",
    admin: true,
    body: { quantity: 5, note: "スモークテスト" },
  });
  check("在庫が元に戻った", afterOut.quantity === supply.quantity, afterOut);
  await call("在庫より多い配布は 409", `${base}/out`, {
    method: "POST",
    admin: true,
    // 入力の上限（100 万）の中で、在庫より多い数
    body: { quantity: supply.quantity + 1 },
    expect: 409,
  });
  await call(
    "物資の履歴",
    `/admin/shelters/${shelter.id}/supply-transactions`,
    { admin: true },
  );
}

if (notImplemented.length > 0) {
  console.log(`\n未実装（501）で飛ばしたもの: ${notImplemented.join("、")}`);
}
console.log(failed === 0 ? "\nすべて通りました" : `\n${failed} 件失敗しました`);
process.exit(failed === 0 ? 0 : 1);
