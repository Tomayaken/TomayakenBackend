import { z } from "@hono/zod-openapi";
import { Name, Uuid } from "./common.js";

export const GENDERS = ["male", "female", "other", "unanswered"] as const;
export const AGE_GROUPS = ["infant", "child", "adult", "elderly"] as const;

export const Gender = z.enum(GENDERS).openapi({
  description:
    "性別。unanswered は本人が回答しないことを選んだ場合。まだ入力していない場合は null",
  example: "female",
});

/** 日本時間の現在の年月（YYYY-MM） */
function currentYearMonth() {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

export const BirthYearMonth = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Must be YYYY-MM.")
  .refine((value) => value >= "1900-01" && value <= currentYearMonth(), {
    message: "Must be between 1900-01 and the current month.",
  })
  .openapi({
    description:
      "生まれた年月（YYYY-MM）。日は持たない。年齢区分は保存せず、この値から計算する（事前登録から災害までの間に区分が変わるため）",
    example: "2024-05",
  });

export const AgeGroup = z.enum(AGE_GROUPS).openapi({
  description: [
    "年齢区分。birthYearMonth から、リクエスト時点の日本時間の年月で計算する（読み取り専用）。",
    "- infant: 0〜2歳",
    "- child: 3〜12歳",
    "- adult: 13〜64歳",
    "- elderly: 65歳以上",
    "",
    "年齢は月単位で数える（生まれた月を迎えたら1つ上がる）。birthYearMonth が null なら null。",
  ].join("\n"),
  example: "infant",
});

const Note = z.string().trim().max(500).openapi({
  description:
    "備考（持病・服薬・必要な配慮など）。健康に関する情報が入りうるので、本人の世帯と管理者 API にしか返さない",
  example: "ミルクアレルギー",
});

const NeedsCare = z.boolean().openapi({
  description: "要配慮者か（持病・障害・妊娠など）",
  example: false,
});

/** 属性（保存された値）。未入力の項目は null */
const attributeFields = {
  gender: Gender.nullable(),
  birthYearMonth: BirthYearMonth.nullable(),
  needsCare: NeedsCare.nullable(),
  note: Note.nullable(),
};

/** レスポンスの属性。保存された値と、そこから計算した年齢区分 */
const attributeResponseFields = {
  ...attributeFields,
  ageGroup: AgeGroup.nullable(),
};

export const MemberAttributesInput = z
  .object(attributeFields)
  .partial()
  .openapi("MemberAttributesInput", {
    description:
      "属性の入力。すべて任意。省略した項目は変えず、null を送るとその項目を消す",
  });

export const User = z
  .object({
    id: Uuid,
    name: Name,
    householdId: Uuid,
    ...attributeResponseFields,
  })
  .openapi("User");

export const UserRef = User.pick({ id: true, name: true }).openapi("UserRef");

export const HouseholdMember = UserRef.extend({
  hasDevice: z.boolean().openapi({
    description:
      "アプリから自分で登録した利用者（端末を持つ本人）なら true。false の家族だけを世帯から外せる",
  }),
  ...attributeResponseFields,
}).openapi("HouseholdMember");

export const PutUserRequest = MemberAttributesInput.extend({
  name: Name,
}).openapi("PutUserRequest", {
  description: "name は必須。属性は任意で、省略した項目は変えない",
});

export const AddHouseholdMemberRequest = MemberAttributesInput.extend({
  name: Name,
}).openapi("AddHouseholdMemberRequest", {
  description: "name は必須。属性は任意",
});

export const UpdateHouseholdMemberRequest = MemberAttributesInput.extend({
  name: Name.optional(),
}).openapi("UpdateHouseholdMemberRequest", {
  description:
    "すべて任意。省略した項目は変えず、null を送るとその項目を消す（name は消せない）",
});

export const Household = z
  .object({
    id: Uuid,
    members: z.array(HouseholdMember),
  })
  .openapi("Household");

/** リクエストに属性の項目が1つでも含まれているか */
export function hasAttributes(body: z.infer<typeof MemberAttributesInput>) {
  return Object.keys(attributeFields).some(
    (key) => body[key as keyof typeof body] !== undefined,
  );
}

/** 属性をまだ保存していない間のレスポンス（#31 で実装するまで） */
export const EMPTY_ATTRIBUTES = {
  gender: null,
  birthYearMonth: null,
  needsCare: null,
  note: null,
  ageGroup: null,
} as const;
