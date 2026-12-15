import { z } from "@hono/zod-openapi";
import { DateTime, itemsOf, Name, Uuid } from "./common.js";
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

export const ProxyCheckinRequest = z
  .object({ name: Name })
  .openapi("ProxyCheckinRequest");

export const ProxyCheckinResponse = z
  .object({ user: User, checkin: Checkin })
  .openapi("ProxyCheckinResponse");
