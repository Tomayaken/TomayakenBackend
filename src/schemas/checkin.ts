import { z } from "@hono/zod-openapi";
import { DateTime, itemsOf, Uuid } from "./common.js";
import { ShelterRef } from "./shelter.js";
import {
  checkCareNeedsOther,
  MemberAttributesInput,
  User,
  UserRef,
} from "./user.js";

export const Checkin = z
  .object({
    id: Uuid,
    userId: Uuid,
    shelterId: Uuid,
    disasterId: Uuid,
    checkedInAt: DateTime,
    checkedOutAt: DateTime.nullable(),
  })
  .openapi("Checkin");

export const CheckinRequest = z
  .object({
    userIds: z.array(Uuid).min(1).optional().openapi({
      description:
        "チェックインする利用者。自分と同じ世帯のメンバーのみ指定できる。省略時は自分（端末トークンの持ち主）のみ",
    }),
    attributes: z
      .array(
        checkCareNeedsOther(MemberAttributesInput.extend({ userId: Uuid })),
      )
      .min(1)
      .optional()
      .openapi({
        description: [
          "事前に属性を登録していない人の属性を、チェックインと同時に登録する。任意。",
          "- 指定できるのは、このリクエストでチェックインする利用者だけ。同じ userId を2回指定すると INVALID_REQUEST。",
          "- PATCH /me/household/members/{userId} と同じく、利用者の属性として保存する。省略した項目は変えず、null を送るとその項目を消す。",
          "- チェックイン全体と同じトランザクションで処理し、チェックインが失敗したら属性も保存しない。",
        ].join("\n"),
      }),
  })
  .openapi("CheckinRequest");

export const CheckinItems = itemsOf(Checkin).openapi("CheckinItems");

// ALREADY_CHECKED_IN の details（説明用。ErrorResponse.details に入る）
export const CheckinConflict = z
  .object({
    userId: Uuid,
    checkinId: Uuid,
    shelter: ShelterRef,
  })
  .openapi("CheckinConflict");

export const MyCheckinsResponse = itemsOf(
  z.object({
    user: UserRef,
    checkin: z
      .object({
        id: Uuid,
        shelter: ShelterRef,
        checkedInAt: DateTime,
      })
      .nullable(),
  }),
).openapi("MyCheckinsResponse");

export const AdminCheckin = z
  .object({
    id: Uuid,
    user: User,
    checkedInAt: DateTime,
    checkedOutAt: DateTime.nullable(),
  })
  .openapi("AdminCheckin");

export const AdminCheckinItems =
  itemsOf(AdminCheckin).openapi("AdminCheckinItems");

export const AdminCheckinQuery = z.object({
  status: z
    .enum(["active"])
    .optional()
    .openapi({
      param: { name: "status", in: "query" },
      description: "active: 滞在中のみ。省略時はactiveな災害の全件",
    }),
});

const count = z.number().int().min(0);

export const ShelterOccupantSummary = z
  .object({
    total: count.openapi({ description: "滞在中の人数", example: 132 }),
    byAgeGroup: z.object({
      infant: count,
      child: count,
      adult: count,
      elderly: count,
      unknown: count.openapi({ description: "生まれた年月が未入力" }),
    }),
    byGender: z.object({
      male: count,
      female: count,
      other: count,
      unanswered: count,
      unknown: count.openapi({ description: "性別が未入力" }),
    }),
    byCareNeed: z
      .object({
        mobility: count,
        nursing_care: count,
        pregnancy: count,
        food_allergy: count,
        medical: count,
        visual: count,
        hearing: count,
        other: count,
      })
      .openapi({
        description:
          "配慮の種類ごとの人数。1人が複数を選べるので、合計は total と一致しない",
      }),
    withCareNeeds: count.openapi({
      description: "配慮の種類を1つ以上選んだ人数",
    }),
    careNeedsUnknown: count.openapi({
      description: "配慮の有無が未入力（careNeeds が null）の人数",
    }),
  })
  .openapi("ShelterOccupantSummary");

/** 代理チェックインで1回に登録できる人数の上限 */
export const PROXY_CHECKIN_MAX_MEMBERS = 20;

export const ProxyCheckinMember = checkCareNeedsOther(
  MemberAttributesInput.extend({
    name: z.string().trim().max(100).nullable().optional().openapi({
      description:
        "名前（任意、100字まで）。省略・null・空文字（空白だけを含む）のときは「名前未入力」として登録する",
      example: "鈴木一郎",
    }),
  }),
)
  // 新しく作る利用者なので、保存済みの careNeeds はない。careNeeds を送らずに
  // careNeedsOther だけを送ったときも、どの項目が悪いかを details.issues で返す
  // （careNeeds を送ったときは checkCareNeedsOther が見る）
  .superRefine(({ careNeeds, careNeedsOther }, ctx) => {
    if (careNeeds === undefined && careNeedsOther != null) {
      ctx.addIssue({
        code: "custom",
        path: ["careNeedsOther"],
        message: 'Requires "other" in careNeeds.',
      });
    }
  })
  .openapi("ProxyCheckinMember", {
    description: [
      "代理チェックインで登録する1人分。すべて任意で、{} でもよい（人数だけを記録する）。",
      "- 属性の項目と検証のルールは MemberAttributesInput と同じ。新しく作る利用者なので、省略した項目と null は未入力として保存する。",
      "- careNeedsOther を送るときは、careNeeds に other を含める（INVALID_REQUEST）。",
    ].join("\n"),
  });

export const ProxyCheckinRequest = z
  .object({
    members: z
      .array(ProxyCheckinMember)
      .min(1)
      .max(PROXY_CHECKIN_MAX_MEMBERS)
      .openapi({
        description: `一緒に来たグループ（家族など）のメンバー。1〜${PROXY_CHECKIN_MAX_MEMBERS}人。単身なら1人だけを入れる。グループで1つの世帯を作る`,
      }),
  })
  .openapi("ProxyCheckinRequest", {
    example: {
      members: [
        {
          name: "鈴木一郎",
          gender: "male",
          birthYearMonth: "1948-02",
          careNeeds: ["mobility"],
        },
        { gender: "female", birthYearMonth: "1950-08" },
      ],
    },
  });

export const ProxyCheckinResponse = z
  .object({
    householdId: Uuid.openapi({
      description: "グループのために作った世帯の ID",
    }),
    items: z
      .array(z.object({ user: User, checkin: Checkin }))
      .openapi({ description: "リクエストの members と同じ順" }),
  })
  .openapi("ProxyCheckinResponse");
