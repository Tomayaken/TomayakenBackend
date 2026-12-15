# DB設計

- DB: PostgreSQL
- ORM / マイグレーション: Drizzle ORM / drizzle-kit
- スキーマ: `src/db/schema.ts`、マイグレーション: `src/db/migrations/`、初期データ: `src/db/seed.ts`

## 共通ルール

- 主キーは **UUID v7**（アプリ側で生成）。型は `uuid`。
- カラム名は snake_case。APIのcamelCaseへの変換はRepositoryで行う。
- 日時は `timestamptz`。
- `created_at` / `updated_at` はDBのデフォルト `now()` を使う。

## テーブルの関係

| 親 | 子 | 外部キー |
| --- | --- | --- |
| households | users | `users.household_id` |
| users | checkins | `checkins.user_id` |
| users | user_location_points | `user_location_points.user_id` |
| shelters | checkins | `checkins.shelter_id` |
| shelters | user_location_points | `user_location_points.declared_shelter_id`（NULL可） |
| shelters | shelter_supplies | `shelter_supplies.shelter_id` |
| shelters | supply_transactions | `supply_transactions.shelter_id` |
| supplies | shelter_supplies | `shelter_supplies.supply_id` |
| supplies | supply_transactions | `supply_transactions.supply_id` |
| disasters | checkins | `checkins.disaster_id` |
| disasters | supply_transactions | `supply_transactions.disaster_id`（NULL可） |

## disasters

災害（＝避難所の開設期間）。同時にactiveにできるのは1件まで。

1つの自治体で運用する前提で、activeな災害はシステム全体で1件とする。自治体ごとに分ける場合は、`municipality_id` を追加し、このインデックスを `UNIQUE (municipality_id) WHERE status = 'active'` に張り替える（[発展構想](./architecture.md#10-発展構想)）。

| カラム | 型 | 制約 | 説明 |
| --- | --- | --- | --- |
| id | uuid | PK | |
| name | text | NOT NULL | 例: 「2026年11月 ○○地震」 |
| status | text | NOT NULL, `active` / `closed` | |
| started_at | timestamptz | NOT NULL | |
| ended_at | timestamptz | NULL可 | closed時に設定 |
| created_at | timestamptz | NOT NULL | |

- 部分ユニークインデックス: `UNIQUE (status) WHERE status = 'active'`（activeは1件まで）
- 終了時は滞在中のチェックインをすべて `ended_at` でチェックアウトし、`user_location_points` を全削除する（[トランザクション](#災害の終了)）。

## shelters

避難所。災害をまたいで使い回す。

| カラム | 型 | 制約 | 説明 |
| --- | --- | --- | --- |
| id | uuid | PK | |
| name | text | NOT NULL | |
| address | text | NULL可 | |
| capacity | integer | NOT NULL, >= 0 | 収容人数 |
| latitude | double precision | NOT NULL, -90〜90 | 現在地から近い避難所を探すのに使う |
| longitude | double precision | NOT NULL, -180〜180 | 同上 |
| created_at | timestamptz | NOT NULL | |
| updated_at | timestamptz | NOT NULL | |

現在人数（`currentOccupancy`）はカラムに持たず、`checkins` の滞在中レコード数から求める。

## households

世帯。住民票の「世帯」に対応させる想定。

| カラム | 型 | 制約 | 説明 |
| --- | --- | --- | --- |
| id | uuid | PK | |
| created_at | timestamptz | NOT NULL | |

## users

避難者・利用者。災害をまたいで使い回す。

| カラム | 型 | 制約 | 説明 |
| --- | --- | --- | --- |
| id | uuid | PK | アプリ利用者はアプリが生成したUUID。世帯メンバー・代理登録はサーバーが生成 |
| household_id | uuid | FK → households.id, NOT NULL | |
| name | text | NOT NULL | 代理チェックインで名前を省略した人は `名前未入力` |
| has_device | boolean | NOT NULL, 既定 false | アプリから自分で登録した利用者（端末を持つ本人）なら true |
| device_token_hash | text | NULL可, UNIQUE | 端末トークン（利用者APIの認証に使う）の SHA-256（16進）。端末を持たない家族・代理登録は null |
| gender | text | CHECK (`male` / `female` / `other` / `unanswered`) | 未入力は NULL |
| birth_year_month | text | CHECK (`YYYY-MM`、1900-01以降) | 生まれた年月。年齢区分は保存せず計算する |
| care_needs | text[] | 値は api.md の配慮の種類 | 空の配列は「配慮は不要」、NULL は未入力 |
| care_needs_other | text | `other` があるときだけ非NULL、1〜100文字 | 「その他」の内容（健康に関する情報が入りうる） |
| created_at | timestamptz | NOT NULL | |
| updated_at | timestamptz | NOT NULL | |

- アプリ利用者が初めて登録されたとき、その人だけの世帯を同時に作る。
- 端末を持たない家族は同じ `household_id` のユーザーとして追加する（`has_device = false`）。
- 管理画面の代理チェックインでは、一緒に来たグループで新しい世帯を1つ作り、メンバーを `has_device = false`・`device_token_hash = null` のユーザーとして作る。受付の混雑時は名前を聞かずに記録できるよう、名前を省略したら `名前未入力` を入れる（`name` は NOT NULL のまま）。
- 利用者APIの認証に使えるのは `has_device = true` の利用者だけ。登録のときに作った端末トークンの SHA-256 を `device_token_hash` に持つ（一意）。トークン自体は保存しない。家族・代理登録は `device_token_hash` が null で、`PUT /users/:userId` での登録・改名もさせない。
- 同じ世帯のメンバーは互いにチェックイン・チェックアウトできる（上下関係はない）。
- 属性（`gender` 〜 `care_needs_other`）は災害をまたいで使う。アプリを入れたときに事前に登録しておき、到着予測と物資の必要量の計算に使う（[api.md](./api.md#属性)）。
- 端末を持たない家族を外すときは、新しい単独世帯を作り、その利用者の `household_id` を移す。利用者 ID と過去のチェックインへの参照は保持する。元の世帯の一覧・人数・チェックイン対象からは外れる。取り外しとチェックインは元の世帯行を `FOR NO KEY UPDATE` でロックしてから所属を確認し、取り外しは滞在中の記録がない場合だけ行う。
- 世帯から外した家族も、過去のチェックインの記録が参照するので行は消さない（外し方は #31 の実装で決める）。
- 将来追加しうる項目: `emergency_contact`

## checkins

避難履歴。

| カラム | 型 | 制約 | 説明 |
| --- | --- | --- | --- |
| id | uuid | PK | |
| disaster_id | uuid | FK → disasters.id, NOT NULL | チェックイン時点のactive災害 |
| user_id | uuid | FK → users.id, NOT NULL | |
| shelter_id | uuid | FK → shelters.id, NOT NULL | |
| checked_in_at | timestamptz | NOT NULL | |
| checked_out_at | timestamptz | NULL可 | NULLのレコードを現在の滞在として扱う |
| was_forecasted | boolean | NOT NULL, 既定 false | チェックイン時点でその避難所の到着予測（180分以内）に入っていたか |
| registered_by | text | NOT NULL, `user` / `admin`, 既定 `user` | 利用者アプリからの登録か、管理画面での受付代理登録か |
| created_at | timestamptz | NOT NULL | |

- 部分ユニークインデックス: `UNIQUE (user_id) WHERE checked_out_at IS NULL`
  - 同時に複数の避難所へ滞在できないようにする制約を、DBにも持たせる。検証はServiceで行うのが基本で、このインデックスはServiceの検証が漏れたときに重複を防ぐ。
- インデックス: `(shelter_id) WHERE checked_out_at IS NULL`（現在人数の集計用）
- `was_forecasted` と `registered_by` は、到着予測のカバー率と未把握分の属性比率の算出に使う（[arrival-forecast.md](./arrival-forecast.md#4-カバー率による補正)）。

## supplies

物資の種類（マスタ）。

| カラム | 型 | 制約 | 説明 |
| --- | --- | --- | --- |
| id | uuid | PK | |
| name | text | NOT NULL | |
| unit | text | NOT NULL | 単位 |
| consumption_type | text | NOT NULL, `daily` / `per_person`, デフォルト `daily` | 必要量の数え方（下記） |
| quantity_per_person | double precision | NOT NULL, >= 0, デフォルト 0 | 1人あたりの必要量 |
| target_age_groups | text[] | NULL可、値は `infant` / `child` / `adult` / `elderly` | 対象とする年齢区分 |
| target_genders | text[] | NULL可、値は `male` / `female` / `other` | 対象とする性別 |
| target_care_needs | text[] | NULL可、値は api.md の配慮の種類 | 対象とする配慮の種類 |
| created_at | timestamptz | NOT NULL | |

- `daily`: 1人1日あたり `quantity_per_person` を消費する（水・食料など）。
- `per_person`: 1人あたり `quantity_per_person` あればよく、日数では増えない（毛布など）。
- 対象属性（`target_age_groups`・`target_genders`・`target_care_needs`）がすべて未指定（NULLまたは空配列）なら全員を対象とし、1つでも指定があればいずれかの条件に当てはまる人（OR条件）を対象として数える。
- 到着予測にもとづく必要量の計算に使う（[arrival-forecast.md](./arrival-forecast.md#5-物資の必要量属性補完移送の提案)）。

データの例は次のとおり（必要量はデモ用の仮の値）。

| name | unit | consumption_type | quantity_per_person | 対象属性の例 |
| --- | --- | --- | --- | --- |
| 水 | bottle | daily | 3 | （全員） |
| 毛布 | piece | per_person | 1 | （全員） |
| 非常食 | meal | daily | 3 | （全員） |
| 簡易トイレ | piece | daily | 5 | （全員） |
| 乳児用ミルク | meal | daily | 6 | `target_age_groups: ['infant']` |

## shelter_supplies

避難所ごとの現在在庫。物理的な現物の量なので、災害ごとには分けない。

| カラム | 型 | 制約 | 説明 |
| --- | --- | --- | --- |
| shelter_id | uuid | PK, FK → shelters.id | |
| supply_id | uuid | PK, FK → supplies.id | |
| quantity | integer | NOT NULL, CHECK (quantity >= 0) | |
| updated_at | timestamptz | NOT NULL | |

- 複合主キー: `(shelter_id, supply_id)`
- 行がない組み合わせは在庫0として扱う。初回入庫時に行を作成する。

## supply_transactions

物資の増減履歴。現在量だけでなく経緯を残す。

| カラム | 型 | 制約 | 説明 |
| --- | --- | --- | --- |
| id | uuid | PK | |
| disaster_id | uuid | FK → disasters.id, NULL可 | 操作時点のactive災害。平時の備蓄入庫ではNULL |
| shelter_id | uuid | FK → shelters.id, NOT NULL | |
| supply_id | uuid | FK → supplies.id, NOT NULL | |
| type | text | NOT NULL, `IN` / `OUT` | 入庫 / 配布 |
| quantity | integer | NOT NULL, CHECK (quantity > 0) | |
| operator_name | text | NULL可 | 管理画面で入力された運営者名（自己申告） |
| note | text | NULL可 | |
| created_at | timestamptz | NOT NULL | |

```text
水 100本 入庫
↓
20本 配布
↓
10本 配布
```

## user_location_points

到着予測に使う位置の履歴（[arrival-forecast.md](./arrival-forecast.md)）。直近60分だけ保持する。

| カラム | 型 | 制約 | 説明 |
| --- | --- | --- | --- |
| id | uuid | PK | |
| user_id | uuid | FK → users.id, NOT NULL | 位置を送った利用者 |
| declared_shelter_id | uuid | FK → shelters.id, NULL可 | 利用者アプリで行き先として申告された避難所 |
| latitude | double precision | NOT NULL, -90〜90 | |
| longitude | double precision | NOT NULL, -180〜180 | |
| accuracy | double precision | NOT NULL, >= 0 | 水平精度（m） |
| speed | double precision | NULL可, >= 0 | OSが算出した速さ（m/s） |
| heading | double precision | NULL可, 0以上360未満 | OSが算出した進行方向（度） |
| recorded_at | timestamptz | NOT NULL | 端末で測位した時刻 |
| received_at | timestamptz | NOT NULL | サーバーが受信した時刻 |

- インデックス: `(user_id, recorded_at)`
- 偽装された位置（`isMocked`）と精度の悪い点・無効な点（`accuracy > 100` または負）、5分を超えて未来または60分より前の点は、受信時に捨てて保存しない。
- 受信時に、そのユーザーの保持期間（60分）より古い点を削除する。チェックイン時はチェックインした人の点を、災害終了時はすべて削除する。

## トランザクション

### 物資の入庫・配布

```text
BEGIN
  入庫の場合: shelter_supplies に quantity = 0 の行を INSERT ... ON CONFLICT DO NOTHING
  shelter_supplies を SELECT ... FOR UPDATE（配布で行がなければ在庫0として扱う）
  配布の場合: quantity < 要求数 なら INSUFFICIENT_SUPPLY でROLLBACK
  shelter_supplies UPDATE
  supply_transactions INSERT
COMMIT
```

- 行を先に作ってからロックする。`SELECT ... FOR UPDATE` は存在しない行をロックできないため、「行がなければ INSERT」にすると、同じ物資への初回入庫が同時に来たとき、2件目が主キー違反で失敗する。

### 世帯まとめてチェックイン

```text
BEGIN
  disasters を SELECT ... WHERE status = 'active' FOR SHARE
    - なければ NO_ACTIVE_DISASTER でROLLBACK
  対象ユーザー全員の滞在中checkinを確認
    - 同じ避難所に滞在中のユーザー → 既存レコードを返す（冪等）
    - 別の避難所に滞在中のユーザーが1人でもいる → ALREADY_CHECKED_IN でROLLBACK
  残りのユーザー分の checkins INSERT（was_forecasted は INSERT の前に判定する）
  対象ユーザーの user_location_points DELETE
COMMIT
```

### 代理チェックイン

```text
BEGIN
  shelters の存在を確認（なければ SHELTER_NOT_FOUND でROLLBACK）
  disasters を SELECT ... WHERE status = 'active' FOR SHARE
    - なければ NO_ACTIVE_DISASTER でROLLBACK
  households INSERT（グループで1件）
  メンバーごとに users INSERT（has_device = false）と checkins INSERT（registered_by = 'admin'）
COMMIT
```

- 新しく作った利用者だけをチェックインするので、滞在中のチェックインの確認はしない。

### 災害の終了

```text
BEGIN
  disasters UPDATE status = 'closed', ended_at = now()
  checkins UPDATE checked_out_at = ended_at
    WHERE disaster_id = :id AND checked_out_at IS NULL
  user_location_points DELETE
COMMIT
```

- チェックインは active な災害の行を `FOR SHARE` で読む（[世帯まとめてチェックイン](#世帯まとめてチェックイン)）。こうすると、終了の `disasters UPDATE` は進行中のチェックインの COMMIT を待ち、続く `checkins UPDATE` がそのチェックインも閉じる。ロックしないと、終了の直前に災害IDを読んだチェックインが、終了後に滞在中のまま残る。
