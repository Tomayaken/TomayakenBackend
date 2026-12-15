# API設計

詳細なリクエスト/レスポンスのスキーマは、`@hono/zod-openapi` が生成する OpenAPI を正とする。本書は概要と設計意図を記述する。

仕様は次の3か所で確認できる。

| 場所 | 用途 |
| --- | --- |
| `docs/openapi.json`（リポジトリ内） | サーバーを起動せずにクライアントのコード生成やモックサーバーに使う。`npm run openapi` で更新する |
| `GET /api/v1/openapi.json` | 起動中のサーバーが配信する仕様 |
| `GET /api/v1/docs` | ブラウザで見られるAPIドキュメント（Swagger UI） |

まだ実装していないエンドポイントも仕様には載っており、呼ぶと `501 NOT_IMPLEMENTED` を返す。

## 共通ルール

| 項目 | ルール |
| --- | --- |
| Prefix | `/api/v1` |
| 形式 | JSON（`Content-Type: application/json`） |
| キー | camelCase |
| ID | UUID v7 文字列 |
| 日時 | ISO 8601（オフセット付き） 例: `2026-11-03T13:30:00+09:00` |
| 一覧 | 配列を直接返さず `{ "items": [...] }` で包む |
| ページング | なし（デモ規模） |
| ステータス | 作成系（チェックイン、世帯メンバー追加、災害の開始、代理チェックイン）は `201`、それ以外の成功は `200` |
| リクエストボディ | ボディを取るPOSTは、項目がすべて任意でも `{}` を送る |

## 認証区分

| 区分 | ヘッダー | 失敗時 |
| --- | --- | --- |
| 公開 | なし | — |
| 利用者 | `Authorization: Bearer <端末トークン>` | ヘッダーなし・どの利用者のものでもないトークン → `401 UNAUTHORIZED` |
| 管理者 | `Authorization: Bearer <Cognito のアクセストークン>` | ヘッダーなし・署名や発行元が違う・期限切れ・ID トークン → `401 UNAUTHORIZED` |

- 端末トークンは、利用者の登録（`PUT /users/:userId`）のレスポンス（201）で1回だけ返す。アプリは端末の安全な保存場所に保存する。
- 管理者のトークンは、運営者が Cognito でログインして受け取る。ローカル開発では `npm run admin:token` で作る（[development.md](./development.md#管理者apiを呼ぶ)）。
- 方式の背景は [architecture.md](./architecture.md#7-認証方針)。

管理者APIはすべて `/api/v1/admin/` 配下に置き、middlewareをパス単位で適用する。本番では、API Gateway の JWT オーソライザーも同じパスに付ける。

## エンドポイント一覧

利用欄の `App` は利用者アプリ（Flutter）、`Admin` は管理画面（React）を表す。

### 公開

| Method | Path | 概要 | 利用 |
| --- | --- | --- | --- |
| GET | `/shelters` | 避難所一覧 | App, Admin |
| GET | `/shelters/nearby?latitude=&longitude=` | 現在地から近い避難所 | App |
| GET | `/shelters/:shelterId` | 避難所詳細 | App, Admin |
| GET | `/disasters/active` | activeな災害 | App, Admin |
| GET | `/shelters/:shelterId/supplies` | 物資の在庫一覧 | App, Admin |
| GET | `/openapi.json` | API仕様（OpenAPI 3.0） | 開発用 |
| GET | `/docs` | APIドキュメント（Swagger UI） | 開発用 |

### 利用者（端末トークン）

| Method | Path | 概要 | 利用 |
| --- | --- | --- | --- |
| PUT | `/users/:userId` | 利用者登録（端末トークン不要。201 で端末トークンを返す）・名前と属性の更新（端末トークンが必要） | App |
| GET | `/me/household` | 自分の世帯とメンバー | App |
| POST | `/me/household/members` | 端末を持たない家族を世帯に追加 | App |
| PATCH | `/me/household/members/:userId` | 世帯メンバーの名前・属性を編集 | App |
| DELETE | `/me/household/members/:userId` | 端末を持たない家族を世帯から外す | App |
| GET | `/me/checkins` | 世帯メンバー全員の現在のチェックイン状態 | App |
| POST | `/me/locations` | 到着予測用の位置情報を送信（複数件まとめて可） | App |
| POST | `/shelters/:shelterId/checkins` | チェックイン（世帯まとめて可） | App |
| POST | `/checkins/:checkinId/checkout` | チェックアウト（世帯メンバー分も可） | App |

### 管理者（`Authorization: Bearer`）

| Method | Path | 概要 | 利用 |
| --- | --- | --- | --- |
| GET | `/admin/shelters/:shelterId/checkins` | 避難者一覧 | Admin |
| GET | `/admin/shelters/:shelterId/checkins/summary` | 滞在者の属性別の人数 | Admin |
| POST | `/admin/shelters/:shelterId/checkins` | 代理チェックイン（アプリを使っていない人の受付。グループまとめて可） | Admin |
| POST | `/admin/checkins/:checkinId/checkout` | 代理チェックアウト | Admin |
| POST | `/admin/shelters/:shelterId/supplies/:supplyId/in` | 入庫 | Admin |
| POST | `/admin/shelters/:shelterId/supplies/:supplyId/out` | 配布 | Admin |
| GET | `/admin/shelters/:shelterId/supply-transactions` | 物資の入出庫履歴 | Admin |
| GET | `/admin/disasters` | 災害一覧（過去分を含む） | Admin |
| POST | `/admin/disasters` | 災害を開始 | Admin |
| POST | `/admin/disasters/:disasterId/close` | 災害を終了 | Admin |
| GET | `/admin/forecast/arrivals` | 避難所ごとの到着予測人数（カバー率補正つき） | Admin |
| GET | `/admin/forecast/supplies` | 到着予測にもとづく物資の過不足と移送の提案 | Admin |

以下、パスは `/api/v1` を省略する。

---

## Shelter

### `GET /shelters`

```json
{
  "items": [
    {
      "id": "0193...",
      "name": "○○小学校",
      "address": "○○市○○町1-2-3",
      "capacity": 500,
      "currentOccupancy": 132,
      "isOverCapacity": false,
      "latitude": 35.0,
      "longitude": 139.0
    }
  ]
}
```

- `currentOccupancy`: `checked_out_at IS NULL` のチェックイン数（受付での代理チェックインを含む）。
- `isOverCapacity`: `currentOccupancy > capacity`。満員でもチェックインは拒否しない。

### `GET /shelters/nearby?latitude=&longitude=&limit=`

アプリがGPSで得た現在地から、近い順に避難所を返す。**このAPIはチェックインを行わない**。フロー全体は [gps-checkin.md](./gps-checkin.md)。

| クエリ | 必須 | 説明 |
| --- | --- | --- |
| `latitude` | ○ | 現在地の緯度（-90〜90） |
| `longitude` | ○ | 現在地の経度（-180〜180） |
| `limit` | | 返す最大件数（1〜20、省略時は5） |

```json
{
  "items": [
    {
      "id": "0193...",
      "name": "○○小学校",
      "capacity": 500,
      "currentOccupancy": 132,
      "isOverCapacity": false,
      "latitude": 35.6812,
      "longitude": 139.7671,
      "distanceMeters": 72
    }
  ]
}
```

- `distanceMeters`: 現在地から避難所までの直線距離（m、四捨五入）。ハーバーサイン公式で求め、道のりではない。
- 距離の上限は設けない。どこまでを「近くにある」とみなすかはアプリが決める（[gps-checkin.md](./gps-checkin.md#フロー)）。
- 避難所は数十件程度の想定なので、全件の距離を計算して並べ替える。件数が増えたら PostGIS などの空間インデックスを検討する。

エラー: `INVALID_REQUEST` (400)

### `GET /shelters/:shelterId`

一覧の1要素と同じ形を返す。

エラー: `SHELTER_NOT_FOUND` (404)

---

## Disaster

### `GET /disasters/active`

```json
{
  "disaster": {
    "id": "0193...",
    "name": "2026年11月 ○○地震",
    "status": "active",
    "startedAt": "2026-11-03T06:00:00+09:00",
    "endedAt": null
  }
}
```

activeな災害がない場合は `{ "disaster": null }` を200で返す。

### `POST /admin/disasters`

Request: `{ "name": "2026年11月 ○○地震" }`

エラー: `DISASTER_ALREADY_ACTIVE` (409)

### `POST /admin/disasters/:disasterId/close`

災害を終了し、滞在中のチェックインをすべてチェックアウトして、到着予測用の位置履歴を全削除する。

エラー: `DISASTER_NOT_FOUND` (404), `DISASTER_ALREADY_CLOSED` (409)

### `GET /admin/disasters`

`{ "items": [disaster, ...] }`（新しい順）

---

## User / Household

### 属性

物資の必要量や必要な対応を判断するために、世帯メンバーごとに属性を持つ（#31）。アプリを入れたときに、本人とスマホを持たない家族の分を事前に登録しておく。災害時には、位置を送ってきた端末の世帯から属性を引けるので、到着前の人の属性も到着予測で使える。事前に登録していない人の分は、チェックイン時にも入力できる。

| 項目 | 値 | 説明 |
| --- | --- | --- |
| `gender` | `male` / `female` / `other` / `unanswered` | `unanswered` は本人が回答しないことを選んだ場合 |
| `birthYearMonth` | `"2024-05"`（YYYY-MM） | 生まれた年月。日は持たない。1900-01〜今月 |
| `careNeeds` | 配慮の種類の配列（下表） | 複数選択。空の配列は「配慮は不要」、`null` は未入力 |
| `careNeedsOther` | string（100字まで） | `careNeeds` に `other` を選んだときだけ入力できる |
| `ageGroup` | `infant` / `child` / `adult` / `elderly` | **読み取り専用**。`birthYearMonth` から計算する |

- すべて任意。まだ入力していない項目は `null` を返す。
- 入力では、省略した項目は変えず、`null` を送るとその項目を消す。

#### 配慮の種類（`careNeeds`）

| 値 | 内容 |
| --- | --- |
| `mobility` | 歩行が困難・車いす |
| `nursing_care` | 介護が必要 |
| `pregnancy` | 妊娠中 |
| `food_allergy` | 食物アレルギー |
| `medical` | 常用薬・医療機器（透析、在宅酸素など） |
| `visual` | 目が不自由 |
| `hearing` | 耳が不自由 |
| `other` | その他（`careNeedsOther` に内容を書く） |

- 自由記述の欄を一般の備考にすると、選択肢で答えられる内容（「車いす」「卵アレルギー」など）まで書かれ、集計や物資の計算に使えなくなる。そのため選択式を基本にし、自由記述は「その他」のときだけにする。「その他」に多く書かれる内容は、選択肢に足していく。
- 乳幼児・高齢者は `birthYearMonth` から分かるので、選択肢に含めない。
- 同じ値を2回選ぶと `INVALID_REQUEST`。
- `careNeeds` と `careNeedsOther` を同じリクエストで送るとき、`careNeeds` に `other` がなければ `careNeedsOther` に文字列を指定できない（`INVALID_REQUEST`）。
- `other` を外すと保存済みの `careNeedsOther` は消える。`careNeedsOther` に文字列だけを送るときは、保存済みの `careNeeds` に `other` が必要。`careNeedsOther: null` は自由記述をクリアする。

#### 年齢区分（`ageGroup`）

- 年齢区分は保存しない。事前登録から災害までの間に区分が変わるため、リクエスト時点の日本時間の年月で計算する。年齢は月単位で数え、生まれた月を迎えたら1つ上がる。

  | `ageGroup` | 年齢 |
  | --- | --- |
  | `infant` | 0〜2歳 |
  | `child` | 3〜12歳 |
  | `adult` | 13〜64歳 |
  | `elderly` | 65歳以上 |

#### 公開範囲

`careNeeds` と `careNeedsOther` には健康に関する情報が入りうるので、本人の世帯（`/me/...`）と管理者APIにしか返さない。

### `PUT /users/:userId`

アプリが初回起動時に生成したUUIDで利用者を登録する。冪等で、既存なら名前と属性を更新する。新規作成時はその利用者だけの世帯を同時に作る。

この認証不要のAPIでは、レスポンスの `careNeeds` と `careNeedsOther` は常に `null`。保存した値は `GET /me/household` から取得する。

Request:

```json
{
  "name": "山田太郎",
  "gender": "male",
  "birthYearMonth": "1985-04",
  "careNeeds": []
}
```

```json
{
  "id": "0193...",
  "name": "山田太郎",
  "householdId": "0193...",
  "gender": "male",
  "birthYearMonth": "1985-04",
  "careNeeds": null,
  "careNeedsOther": null,
  "ageGroup": "adult"
}
```

エラー: `INVALID_REQUEST` (400), `FORBIDDEN` (403, 端末を持たない家族のID)

### `GET /me/household`

メンバーは登録順。`hasDevice` が `false` のメンバー（端末を持たない家族）だけを世帯から外せる。

```json
{
  "id": "0193...",
  "members": [
    {
      "id": "0193...",
      "name": "山田太郎",
      "hasDevice": true,
      "gender": "male",
      "birthYearMonth": "1985-04",
      "careNeeds": [],
      "careNeedsOther": null,
      "ageGroup": "adult"
    },
    {
      "id": "0193...",
      "name": "山田花子",
      "hasDevice": false,
      "gender": "female",
      "birthYearMonth": "2024-05",
      "careNeeds": ["food_allergy", "other"],
      "careNeedsOther": "心臓の持病で通院中",
      "ageGroup": "infant"
    }
  ]
}
```

### `POST /me/household/members`

端末を持たない家族を、自分と同じ世帯に追加する。IDはサーバーが生成する。

Request: `{ "name": "山田花子", "gender": "female", "birthYearMonth": "2024-05" }`（属性は任意）

Response: 作成したユーザー（`PUT /users/:userId` のレスポンスと同じ形）

### `PATCH /me/household/members/:userId`

自分を含む、同じ世帯のメンバーの名前と属性を編集する。端末を持つメンバーも編集できる。

Request: `{ "careNeeds": ["mobility"] }`（すべて任意。`name` は `null` にできない）

Response: 編集後のユーザー

エラー: `INVALID_REQUEST` (400), `FORBIDDEN` (403, 別の世帯の利用者), `USER_NOT_FOUND` (404)

### `DELETE /me/household/members/:userId`

端末を持たない家族を世帯から外す。過去のチェックインの記録は残す。

Response: 外したあとの世帯（`GET /me/household` と同じ形）

エラー:

| code | status | 条件 |
| --- | --- | --- |
| `FORBIDDEN` | 403 | 端末を持つメンバー・自分・別の世帯の利用者（取り外し済みを含む） |
| `USER_NOT_FOUND` | 404 | 利用者 ID が存在しない |
| `MEMBER_CHECKED_IN` | 409 | 避難所に滞在中。先にチェックアウトする |

---

## CheckIn

### `POST /shelters/:shelterId/checkins`

Request:

```json
{
  "userIds": ["<自分のid>", "<世帯メンバーのid>"],
  "attributes": [
    { "userId": "<世帯メンバーのid>", "gender": "female", "birthYearMonth": "1950-08", "careNeeds": ["mobility"] }
  ]
}
```

- `userIds` は任意。省略時は自分（端末トークンの持ち主）のみ。その場合もボディは `{}` を送る。
- 指定できるのは自分と同じ世帯のメンバーのみ。
- 全員分を1トランザクションで処理する。
  - 同じ避難所に滞在中のユーザーは既存のチェックインを返す（冪等）。
  - 別の避難所に滞在中のユーザーが1人でもいれば、全体を取り消して409を返す。アプリは「○○から移動しますか？」と確認し、チェックアウト後に再度チェックインする。
- チェックインはactiveな災害に自動で紐づく。
- `attributes` は任意。指定した人の属性をチェックインと同時に保存する。
  - 指定できるのは、このリクエストでチェックインする利用者だけ。同じ `userId` を2回指定すると `INVALID_REQUEST`。
  - `PATCH /me/household/members/:userId` と同じく利用者の属性として保存する。チェックインが失敗したら属性も保存しない。

Response:

```json
{
  "items": [
    {
      "id": "0193...",
      "userId": "0193...",
      "shelterId": "0193...",
      "disasterId": "0193...",
      "checkedInAt": "2026-11-03T13:30:00+09:00",
      "checkedOutAt": null
    }
  ]
}
```

エラー:

| code | status | 条件 |
| --- | --- | --- |
| `INVALID_REQUEST` | 400 | |
| `FORBIDDEN` | 403 | 世帯外のユーザーが含まれる |
| `SHELTER_NOT_FOUND` | 404 | |
| `NO_ACTIVE_DISASTER` | 409 | |
| `ALREADY_CHECKED_IN` | 409 | 別の避難所に滞在中のユーザーがいる。`details` に対象ユーザーと滞在先を含める |

`ALREADY_CHECKED_IN` の例:

```json
{
  "error": {
    "code": "ALREADY_CHECKED_IN",
    "message": "Some users are already checked in to another shelter.",
    "details": {
      "conflicts": [
        {
          "userId": "0193...",
          "checkinId": "0193...",
          "shelter": { "id": "0193...", "name": "△△公民館" }
        }
      ]
    }
  }
}
```

### `POST /checkins/:checkinId/checkout`

自分または同じ世帯のメンバーのチェックインに `checked_out_at` を設定する。世帯全員をチェックアウトする場合は、アプリが人数分呼び出す。

Response: 更新後のチェックイン

エラー: `CHECKIN_NOT_FOUND` (404), `FORBIDDEN` (403), `NOT_CHECKED_IN` (409, チェックアウト済み)

### `GET /me/checkins`

世帯メンバー全員の現在の滞在状態を返す。

```json
{
  "items": [
    {
      "user": { "id": "0193...", "name": "山田太郎" },
      "checkin": {
        "id": "0193...",
        "shelter": { "id": "0193...", "name": "○○小学校" },
        "checkedInAt": "2026-11-03T13:30:00+09:00"
      }
    },
    {
      "user": { "id": "0193...", "name": "山田花子" },
      "checkin": null
    }
  ]
}
```

### `GET /admin/shelters/:shelterId/checkins`

| Query | 説明 |
| --- | --- |
| `status=active` | 滞在中のみ（省略時はactive災害の全件） |

- activeな災害のチェックインだけを、到着順（`checkedInAt` の昇順）で返す。
- activeな災害がなければ、エラーにせず空の一覧を返す。
- `user` には保存済みの属性（`careNeeds`・`careNeedsOther` を含む）と年齢区分が入る。

```json
{
  "items": [
    {
      "id": "0193...",
      "user": {
        "id": "0193...",
        "name": "山田太郎",
        "householdId": "0193...",
        "gender": "male",
        "birthYearMonth": "1985-04",
        "careNeeds": [],
        "careNeedsOther": null,
        "ageGroup": "adult"
      },
      "checkedInAt": "2026-11-03T13:30:00+09:00",
      "checkedOutAt": null
    }
  ]
}
```

### `GET /admin/shelters/:shelterId/checkins/summary`

activeな災害で、いま避難所に滞在している（チェックアウトしていない）人を、属性ごとに数える。activeな災害がなければ、エラーにせずすべて `0` を返す。

```json
{
  "total": 132,
  "byAgeGroup": { "infant": 4, "child": 18, "adult": 70, "elderly": 30, "unknown": 10 },
  "byGender": { "male": 60, "female": 58, "other": 1, "unanswered": 3, "unknown": 10 },
  "byCareNeed": {
    "mobility": 6, "nursing_care": 3, "pregnancy": 2, "food_allergy": 5,
    "medical": 4, "visual": 1, "hearing": 1, "other": 2
  },
  "withCareNeeds": 18,
  "careNeedsUnknown": 25
}
```

- `unknown` / `careNeedsUnknown` はその項目が未入力の人数。
- `byCareNeed` は1人が複数を選べるので、合計は `total` と一致しない。配慮が必要な人の数は `withCareNeeds` を使う。

### `POST /admin/shelters/:shelterId/checkins`

アプリを使っていない人（スマホを持たない人、アプリを入れていない人など）を、避難所の受付で運営者が代わりにチェックインする。アプリを使っていない人も現在人数（`currentOccupancy`）と物資の計算に入れ、到着予測のカバー率を求める（[arrival-forecast.md](./arrival-forecast.md#4-カバー率による補正)）ために使う。

Request:

```json
{
  "members": [
    { "name": "鈴木一郎", "gender": "male", "birthYearMonth": "1948-02", "careNeeds": ["mobility"] },
    { "gender": "female", "birthYearMonth": "1950-08" },
    {}
  ]
}
```

- `members`: 一緒に来たグループ（家族など）のメンバー。1〜20人。単身なら1人だけを入れる。
- グループで1つの新しい世帯を作り、メンバーごとに端末を持たない利用者（`hasDevice: false`、端末トークンなし）とチェックインを作る。全員分を1トランザクションで処理し、失敗したら誰も登録しない。
- 名前（`name`）は任意。受付が混んでいても、人数と属性だけで記録できるようにする。省略・`null`・空文字（空白だけを含む）のときは `"名前未入力"` という名前で登録する（`users.name` は NOT NULL のため）。100字まで。
- 属性（`gender`・`birthYearMonth`・`careNeeds`・`careNeedsOther`）はすべて任意で、項目と検証のルールは[属性](#属性)と同じ。新しく作る利用者なので、省略した項目と `null` は未入力として保存する。`careNeedsOther` を送るときは `careNeeds` に `other` を含める。
- チェックインはactiveな災害に自動で紐づき、受付で登録したもの（`checkins.registered_by = 'admin'`）として記録する。利用者アプリのチェックインは `'user'`。
- いつも新しい利用者を作るので、別の避難所に滞在中（`ALREADY_CHECKED_IN`）にはならない。アプリの利用者が受付に来たときは、代理チェックインではなくアプリでチェックインしてもらう（二重に数えないため）。

Response（`201`）: 作った世帯のIDと、メンバーごとの利用者とチェックイン。`items` はリクエストの `members` と同じ順。

```json
{
  "householdId": "0193...",
  "items": [
    {
      "user": {
        "id": "0193...",
        "name": "鈴木一郎",
        "householdId": "0193...",
        "gender": "male",
        "birthYearMonth": "1948-02",
        "careNeeds": ["mobility"],
        "careNeedsOther": null,
        "ageGroup": "elderly"
      },
      "checkin": {
        "id": "0193...",
        "userId": "0193...",
        "shelterId": "0193...",
        "disasterId": "0193...",
        "checkedInAt": "2026-11-03T13:30:00+09:00",
        "checkedOutAt": null
      }
    }
  ]
}
```

エラー:

| code | status | 条件 |
| --- | --- | --- |
| `INVALID_REQUEST` | 400 | `members` が0人・21人以上、属性の値が不正など |
| `UNAUTHORIZED` | 401 | |
| `SHELTER_NOT_FOUND` | 404 | |
| `NO_ACTIVE_DISASTER` | 409 | activeな災害がない |

- 利用者アプリのチェックインと同じく、active な災害の行を `FOR SHARE` で読んでから登録する。災害の終了と同時に来ても、終了後に滞在中のまま残らない（[database.md](./database.md#災害の終了)）。
- 帰るときは代理チェックアウト（`POST /admin/checkins/:checkinId/checkout`）を使う。

### `POST /admin/checkins/:checkinId/checkout`

世帯の制約なしにチェックアウトする。

Response: 更新後のチェックイン

エラー: `CHECKIN_NOT_FOUND` (404), `NOT_CHECKED_IN` (409, チェックアウト済み)

---

## Supply

### `GET /shelters/:shelterId/supplies`

全物資マスタを返し、在庫行がないものは `quantity: 0` とする。

```json
{
  "items": [
    {
      "id": "0193...",
      "name": "水",
      "unit": "bottle",
      "quantity": 120
    }
  ]
}
```

### `POST /admin/shelters/:shelterId/supplies/:supplyId/in`
### `POST /admin/shelters/:shelterId/supplies/:supplyId/out`

Request:

```json
{
  "quantity": 20,
  "operatorName": "受付担当A",
  "note": "朝の配布"
}
```

- `quantity`: 1以上、1,000,000以下の整数（必須）
- `operatorName`, `note`: 任意。空文字は `null` として記録する
- 在庫更新と履歴の記録を1トランザクションで行う（[database.md](./database.md#物資の入庫配布)）。
- activeな災害があれば履歴に紐づける。なくても入庫・配布はできる（平時の備蓄）。
- 在庫行がない物資への入庫は、在庫0から数える。配布は在庫0として扱うので `INSUFFICIENT_SUPPLY` になる。

Response: 更新後の在庫（`{ id, name, unit, quantity }`）

エラー: `INVALID_REQUEST` (400), `SHELTER_NOT_FOUND` / `SUPPLY_NOT_FOUND` (404), `INSUFFICIENT_SUPPLY` (409, 配布のみ。`details` に `{ "available": 現在の在庫, "requested": 要求数 }`)

### `GET /admin/shelters/:shelterId/supply-transactions`

新しい順（`createdAt` の降順）に返す。

エラー: `SHELTER_NOT_FOUND` (404)

| Query | 説明 |
| --- | --- |
| `disasterId` | 指定した災害の履歴のみ |
| `supplyId` | 指定した物資の履歴のみ |

```json
{
  "items": [
    {
      "id": "0193...",
      "supply": { "id": "0193...", "name": "水", "unit": "bottle" },
      "type": "OUT",
      "quantity": 20,
      "operatorName": "受付担当A",
      "note": "朝の配布",
      "disasterId": "0193...",
      "createdAt": "2026-11-03T14:00:00+09:00"
    }
  ]
}
```

---

## Forecast

アルゴリズム・カバー率補正・属性補完の詳細は [arrival-forecast.md](./arrival-forecast.md) を参照。

### `POST /me/locations`

到着予測に使う位置情報を送信する。通信が途切れたときの再送に対応できるよう、複数の点をまとめて受け取る。

Request:

```json
{
  "points": [
    {
      "latitude": 35.6815,
      "longitude": 139.7665,
      "accuracy": 12.5,
      "speed": 1.1,
      "heading": 42.0,
      "isMocked": false,
      "recordedAt": "2026-11-03T13:20:00+09:00"
    }
  ],
  "declaredShelterId": "0193..."
}
```

- `points`: 1〜100件（必須）
  - `latitude`（-90〜90）、`longitude`（-180〜180）、`accuracy`（水平精度m）、`recordedAt`（端末で測位した日時）は必須
  - `speed`（0以上の速さm/s）、`heading`（0以上360未満の進行方向）、`isMocked`（偽装された位置か、省略時は `false`）は任意
  - OSが値を取れなかったときの無効値（iOS の `-1` など負の値）は400にしない。`speed`・`heading` は `null` として扱い、`accuracy` が負の点は保存しない
- `declaredShelterId`: 利用者がアプリで行き先として選んだ避難所のID（任意。`null` または省略時は申告なし）。保存される位置の行に紐づけ、最新の有効点に値があれば向きによる推定より優先する。
- activeな災害がない場合、または本人がすでにいずれかの避難所にチェックイン中（滞在中）の場合は、点を保存せず `{ "tracking": false, "acceptedCount": 0 }` を `200` で返す。アプリはこれを受け取ったら定期送信を止める。
- 保存対象外の点（`accuracy > 100` または負、`isMocked: true`、`recordedAt` がサーバーの時刻より5分を超えて未来または60分より前）は捨て、実際に保存した件数を `acceptedCount` に返す。
- 受信時に、その利用者の60分より古い位置履歴を削除する。

Response:

```json
{
  "tracking": true,
  "acceptedCount": 1
}
```

エラー: `INVALID_REQUEST` (400), `UNAUTHORIZED` (401), `SHELTER_NOT_FOUND` (404, 存在しない `declaredShelterId`)

### `GET /admin/forecast/arrivals`

避難所ごとの30分 / 60分 / 180分以内の到着予測人数と、適用したカバー率を返す。個人の位置は返さない。

```json
{
  "disasterId": "0193...",
  "calculatedAt": "2026-11-03T13:30:00+09:00",
  "items": [
    {
      "shelter": {
        "id": "0193...",
        "name": "第一小学校",
        "capacity": 500,
        "currentOccupancy": 132,
        "isOverCapacity": false
      },
      "coverage": {
        "rate": 0.5,
        "source": "shelter",
        "sampleSize": 24
      },
      "within30Min": { "observed": 6, "estimated": 12 },
      "within60Min": { "observed": 11, "estimated": 22 },
      "within180Min": { "observed": 15, "estimated": 30 },
      "byMethod": {
        "nearby": 2,
        "declared": 0,
        "heading": 10,
        "osHeading": 0,
        "paused": 3
      }
    }
  ]
}
```

- `observed`: アプリの位置情報から把握できている未チェックインの世帯人数（補正前）。
- `estimated`: カバー率で割り戻した推定人数（`observed === 0` なら `0`、それ以外は `ceil(observed / coverage.rate)`）。
- 時間幅は累積（30分以内の人数は60分・180分以内にも含む）。`byMethod` は180分以内の `observed` の判定方法別内訳。
- `coverage.source`: `"shelter"`（その避難所の実測）/ `"overall"`（災害全体の実測）/ `"default"`（初期値 `0.5`）。`sampleSize` はそのカバー率の分母となったチェックイン人数（`"default"` のときはその避難所の累計チェックイン人数）。
- activeな災害がない場合はエラーにせず、`disasterId: null` で全避難所の予測人数を `0`（`coverage: { rate: 0.5, source: "default", sampleSize: 0 }`）として返す。

エラー: `UNAUTHORIZED` (401)

### `GET /admin/forecast/supplies?days=1`

現在人数と180分以内の補正後予測到着人数をもとに、避難所ごとの物資の過不足と、余剰避難所から不足避難所への移送の提案を返す。

| Query | 必須 | 説明 |
| --- | --- | --- |
| `days` | | 想定日数（1〜14の整数、省略時は1） |

```json
{
  "disasterId": "0193...",
  "calculatedAt": "2026-11-03T13:30:00+09:00",
  "days": 1,
  "shelters": [
    {
      "shelter": {
        "id": "0193...",
        "name": "第一小学校",
        "capacity": 500,
        "currentOccupancy": 132,
        "isOverCapacity": false
      },
      "forecastArrivals": 30,
      "supplies": [
        {
          "supply": {
            "id": "0193...",
            "name": "水",
            "unit": "bottle",
            "consumptionType": "daily",
            "quantityPerPerson": 3
          },
          "targetCount": 162,
          "currentStock": 400,
          "required": 486,
          "balance": -86
        }
      ]
    }
  ],
  "transfers": [
    {
      "supply": { "id": "0193...", "name": "水", "unit": "bottle" },
      "fromShelter": { "id": "0193...", "name": "市民体育館" },
      "toShelter": { "id": "0193...", "name": "第一小学校" },
      "quantity": 86,
      "distanceMeters": 5820
    }
  ]
}
```

- `forecastArrivals`: その避難所の `within180Min.estimated`（180分以内の補正後予測到着人数）。
- `targetCount`: その物資の対象人数。全員対象の物資では `currentOccupancy + forecastArrivals`、対象属性（年齢区分・性別・配慮項目）が指定された物資では属性補完後の人数を `ceil` で切り上げた整数。
- `required`: `consumptionType` が `"daily"` なら `ceil(targetCount × quantityPerPerson × days)`、`"per_person"` なら `ceil(targetCount × quantityPerPerson)`。
- `balance`: `currentStock - required`（正なら余剰、負なら不足）。
- `transfers`: 不足量が大きい避難所から順に、直線距離が近い余剰避難所から引き当てた移送の提案。`distanceMeters` は避難所間の直線距離（m、四捨五入）。実際の移送は既存の入庫・配布APIで行う。
- activeな災害がない場合はエラーにせず、`disasterId: null`・`forecastArrivals: 0`（`currentOccupancy: 0`）として現在在庫を返す。

エラー: `INVALID_REQUEST` (400), `UNAUTHORIZED` (401)

---

## Validation

リクエストはRouteでZodスキーマにより検証し、不正な入力はServiceまで渡さない。スキーマは `src/schemas/` に置き、OpenAPIの生成元を兼ねる。

```ts
const CheckInRequest = z.object({
  userIds: z.array(z.string().uuid()).min(1).optional(),
});
```

## エラー形式

```json
{
  "error": {
    "code": "SHELTER_NOT_FOUND",
    "message": "Shelter not found.",
    "details": {}
  }
}
```

`details` は任意。`INVALID_REQUEST` では `details.issues` に、項目（`path`）ごとの理由（`message`）が入る。`message` は開発者向けで、画面表示の文言はクライアントが `code` から決める。

| code | HTTP Status |
| --- | --- |
| `INVALID_REQUEST` | 400 |
| `UNAUTHORIZED` | 401 |
| `FORBIDDEN` | 403 |
| `USER_NOT_FOUND` | 404 |
| `SHELTER_NOT_FOUND` | 404 |
| `CHECKIN_NOT_FOUND` | 404 |
| `SUPPLY_NOT_FOUND` | 404 |
| `DISASTER_NOT_FOUND` | 404 |
| `NOT_FOUND` | 404（存在しないパス） |
| `ALREADY_CHECKED_IN` | 409 |
| `NOT_CHECKED_IN` | 409 |
| `MEMBER_CHECKED_IN` | 409（滞在中の家族を世帯から外そうとした） |
| `INSUFFICIENT_SUPPLY` | 409 |
| `NO_ACTIVE_DISASTER` | 409 |
| `DISASTER_ALREADY_ACTIVE` | 409 |
| `DISASTER_ALREADY_CLOSED` | 409 |
| `INTERNAL_ERROR` | 500 |
| `NOT_IMPLEMENTED` | 501（仕様だけ定義し、まだ実装していないエンドポイント） |

## 認証の発展

- 利用者: `user-auth.ts` を、マイナンバーカード（JPKI）による本人確認に差し替える。Serviceは「リクエスト者のuserId」だけを受け取るため影響しない。
- 管理者: Cognito のグループで Role を導入し、`admin-auth.ts` でトークンのグループ（`cognito:groups`）を見る。

| Role | 権限 |
| --- | --- |
| User | 自分・世帯のチェックイン |
| Operator | 避難者一覧、物資更新、代理チェックイン |
| Admin | 避難所・災害の設定 |
