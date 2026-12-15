# 利用者アプリ（Flutter）への依頼事項

バックエンドの設計に合わせて、利用者アプリ側で実装してほしいことをまとめる。API仕様の詳細は OpenAPI（`docs/openapi.json`。サーバー起動中は `/api/v1/docs` でも見られる）を正とし、概要は [api.md](../api.md) を参照。

## 1. API接続

- Base URL は環境ごとに切り替えられるようにする（ローカル: 開発PCのLAN IP:3000 / 本番: API GatewayのURL）。
- OpenAPI（リポジトリの `docs/openapi.json`）から `openapi-generator`（dart / dart-dio）でクライアントを生成して使うことを推奨。
- サーバーの実装を待たずに開発できるよう、`docs/openapi.json` からモックサーバーを立てられる（例: `npx @stoplight/prism-cli mock docs/openapi.json`）。
- エラーレスポンスは `{ "error": { "code", "message", "details" } }`。画面の文言は `message` ではなく `code` から決める（[エラーコード一覧](../api.md#エラー形式)）。

## 2. 利用者の識別（端末トークン）

1. 初回起動時に **UUID v7**（v4でも可）を生成する。
2. 名前入力画面を出し、`PUT /api/v1/users/:userId`（body: `{ "name" }`）で登録する。新規登録なら `201` で、レスポンスの `deviceToken` に端末トークンが入る。**トークンを返すのはこのときだけ**。
3. 利用者IDと端末トークンを、端末の安全な保存場所（`flutter_secure_storage`。Keychain / Keystore）に保存する。`shared_preferences` には置かない。
4. 以降、利用者APIにはすべて `Authorization: Bearer <deviceToken>` ヘッダーを付ける。名前や属性を変えるときの `PUT /users/:userId` にも付ける（`200` が返る）。
5. `401 UNAUTHORIZED` が返った場合（DBの作り直し、トークンの消失など）は、保存しているIDとトークンを捨て、**新しいUUIDで** 1 からやり直す。同じIDでは登録し直せない（トークンなしの `PUT` も `401` になる）。

> 発表では「現在は端末ごとのトークンによる識別。将来はマイナンバーカードで本人確認」と説明する想定。差し替え時もヘッダー部分が変わるだけになるよう、HTTPクライアントの共通処理（interceptor）でヘッダーを付けてほしい。方式の背景は [architecture.md](../architecture.md#7-認証方針)。

## 3. 世帯メンバー

- スマホを持たない家族（子ども・高齢者など）を `POST /api/v1/me/household/members`（body: `{ "name" }`）で追加する画面を用意する。
- 世帯メンバー一覧は `GET /api/v1/me/household`。
- **属性の事前登録**:
  - アプリを入れたときの登録の流れで、本人と家族の属性（性別・生まれた年月・必要な配慮）も入力してもらう。すべて任意。
  - 必要な配慮は選択肢から複数選んでもらう（`careNeeds`）。自由記述の欄は「その他」を選んだときだけ表示する（`careNeedsOther`）。選択肢で答えられる内容を自由記述に書かれると、集計に使えなくなるため。「配慮は不要」を選べるようにし、そのときは空の配列を送る。
  - 本人は `PUT /users/:userId`、家族は `POST /me/household/members` のボディに属性を足して送る。
  - 編集は `PATCH /me/household/members/:userId`、家族を外すのは `DELETE /me/household/members/:userId`（`hasDevice: false` の人だけ）。
  - 取り外しが成功すると更新後の世帯が返るので、世帯一覧とチェックイン対象を更新する。滞在中の家族には `409 MEMBER_CHECKED_IN` が返るので、先にチェックアウトを案内する。
  - 年齢区分（`ageGroup`）はサーバーが計算して返すので、アプリは生まれた年月だけを送る。
  - 項目と値は [api.md の「属性」](../api.md#属性) を参照。
- 同じ世帯のメンバーは、誰でも全員分のチェックイン・チェックアウトができる。
- 自分のスマホを持つ家族は、それぞれのアプリで個別に登録・チェックインする（既存世帯への参加機能は現段階ではない）。

## 4. 災害モード

- 起動時・復帰時に `GET /api/v1/disasters/active` を呼ぶ。
  - 現段階はactiveな災害がシステム全体で1件の前提。将来、自治体ごとに災害を分ける場合は、検出した避難所を指定して取得する形になる。災害の取得はAPIクライアントの1か所にまとめてほしい。
- `disaster` が `null` の場合はチェックインできない（`409 NO_ACTIVE_DISASTER`）。「現在開設中の避難所はありません」等を表示する。

## 5. GPSによる避難所検出

フロー全体は [gps-checkin.md](../gps-checkin.md)。

- 端末のGPSで現在地を取得する（`geolocator` 等）。
- 取得した緯度・経度で `GET /api/v1/shelters/nearby?latitude=&longitude=` を呼ぶ。近い順の避難所が `distanceMeters`（現在地からの直線距離）付きで返る。
- サーバーは距離の上限を設けない。どこまでを「近くにある」とみなして「○○が近くにあります」と表示するかは、端末の測位精度（accuracy）も見てアプリ側で決めてよい。
- いちばん近い避難所だけでなく候補を並べ、利用者が選べるようにする（避難所どうしが近い場合や、屋内でGPSがずれる場合に備える）。
- **近くにいるだけでチェックインしないこと。** 必ず利用者がボタンを押してチェックインする。
- 必要な権限: 位置情報（iOS: `NSLocationWhenInUseUsageDescription`、Android: `ACCESS_FINE_LOCATION`）。避難所の検出とフォアグラウンドでの位置送信は使用中の権限で足りる。バックグラウンド送信まで行う場合は [9. 到着予測のための位置情報送信](#9-到着予測のための位置情報送信) を参照。

## 6. 避難所一覧からの選択（現在地が取れない場合）

- 位置情報の権限がない、測位できないなどの場合は、`GET /api/v1/shelters` で一覧を表示し、選んだ避難所でチェックインできるようにする。
- `latitude` / `longitude` は地図表示に使ってよい（全避難所に入っている）。
- `isOverCapacity: true` の避難所は「定員超過」と表示する（チェックイン自体はできる）。

## 7. チェックイン

- チェックイン画面では、世帯メンバーの中からチェックインする人を選べるようにする（デフォルトは全員）。
- `POST /api/v1/shelters/:shelterId/checkins`（body: `{ "userIds": [...] }`）。省略時は自分のみ。
- 1トランザクションで処理するため、全員分が成功するか全員分が失敗するかのどちらかになる。
- `409 ALREADY_CHECKED_IN` が返った場合は、次のように扱う。
  - `details.conflicts` に、別の避難所に滞在中のメンバーと滞在先が入っている。
  - 「△△公民館から○○小学校へ移動しますか？」と確認し、OKなら該当チェックインを `POST /checkins/:checkinId/checkout` してから、再度チェックインする。
- 同じ避難所に既にチェックイン済みの人が含まれていてもエラーにならない（既存のチェックインが返る）。

## 8. 現在の状態とチェックアウト

- ホーム画面等で `GET /api/v1/me/checkins` を呼び、世帯メンバーごとの滞在先を表示する（未チェックインは `checkin: null`）。
- チェックアウトは `POST /api/v1/checkins/:checkinId/checkout`。世帯全員をチェックアウトする場合は人数分呼ぶ。
- 災害が終了すると、サーバー側で全員自動的にチェックアウトされる。

## 9. 到着予測のための位置情報送信

設計の背景は [arrival-forecast.md](../arrival-forecast.md) を参照。

- **送信する条件**:
  - activeな災害があり（`GET /api/v1/disasters/active` の `disaster` が非 `null`）、本人が未チェックインで、かつ利用者がアプリ上で位置情報の送信に**明示的に同意（ON）**している間だけ送信する。
- **送信間隔とAPI**:
  - 目安 **2分おき** に測位し、`POST /api/v1/me/locations` で送信する。
  - body: `{ "points": [{ "latitude", "longitude", "accuracy", "speed"?, "heading"?, "isMocked"?, "recordedAt" }], "declaredShelterId"?: string | null }`
  - `recordedAt` には送信時刻ではなく、**端末で測位した時刻**（ISO 8601、オフセット付き）を入れる。`speed`（m/s）・`heading`（0以上360未満）・`isMocked` はOSから有効な値が取れたときだけ付ける。
  - 通信が途切れて送れなかった点は端末に一時保持し、通信復帰時に `points`（1回あたり最大100件）へまとめて再送してよい（60分より古い点はサーバー側で破棄されるため送らなくてよい）。
- **行き先の申告（任意・優先度低）**:
  - アプリ側で「この避難所に向かう」を選ぶUIを用意する場合は、`declaredShelterId` に避難所IDを入れて送る（取り消した場合は `null` または省略）。未実装なら省略のままでよい。
- **送信の停止**:
  - 本人がチェックインしたとき、またはレスポンスで `{ "tracking": false }` が返ったとき（災害終了・チェックイン済み）は定期送信を止める。
- **フォアグラウンド / バックグラウンド**:
  - **最低限、アプリを開いている間（フォアグラウンド）の定期送信を必須**とする。
  - 余裕があればバックグラウンドでの継続取得（iOS: `NSLocationAlwaysAndWhenInUseUsageDescription` と Background Modes、Android: `ACCESS_BACKGROUND_LOCATION` と Foreground Service）にも対応してほしい。

## 10. 物資情報（任意）

- `GET /api/v1/shelters/:shelterId/supplies` で避難所の在庫を表示できる（認証不要）。表示するかはアプリ側の判断でよい。
