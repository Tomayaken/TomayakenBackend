# 管理画面（React）への依頼事項

バックエンドの設計に合わせて、運営者向け管理画面で実装してほしいことをまとめる。API仕様の詳細は OpenAPI（`docs/openapi.json`。サーバー起動中は `/api/v1/docs` でも見られる）を正とし、概要は [api.md](../api.md) を参照。

## 1. 技術・接続

- React + Vite。本番は S3 + CloudFront に配置する。
- API の Base URL は環境変数（例: `VITE_API_BASE_URL`）で切り替える。
- OpenAPI（リポジトリの `docs/openapi.json`）から型を生成して使うことを推奨（例: `openapi-typescript` + `openapi-fetch`）。
- サーバーの実装を待たずに開発できるよう、`docs/openapi.json` からモックサーバーを立てられる（例: `npx @stoplight/prism-cli mock docs/openapi.json`）。
- 本番のOriginはバックエンドの `CORS_ORIGIN` に登録する必要があるため、CloudFrontのドメインが決まったら共有してほしい。
- エラーレスポンスは `{ "error": { "code", "message", "details" } }`。画面の文言は `code` から決める（[エラーコード一覧](../api.md#エラー形式)）。

## 2. 管理者認証（Cognito）

- `/api/v1/admin/*` には `Authorization: Bearer <アクセストークン>` が必要。運営者は Cognito のユーザープールのアカウントでログインする（アカウントはメンテナーが作る。自分では登録できない）。
- ログイン画面でユーザー名とパスワードを入力させ、Cognito でログインする（例: `amazon-cognito-identity-js` や AWS Amplify の Auth。SRP 認証を使う）。ユーザープール ID とクライアント ID は環境変数で渡す（値は [infrastructure.md](../infrastructure.md#管理者の認証cognito) の `TomayakenAuth` の出力）。
- 送るのは **アクセストークン**。ID トークンでは `401` になる。
- アクセストークンの有効期限は 1 時間。リフレッシュトークン（7 日）で取り直す。
- `401 UNAUTHORIZED` が返ったらログイン画面に戻す。本番では API Gateway が返す 401 にも CORS のヘッダーが付くので、ブラウザから読める。
- トークンの付与はAPIクライアントの共通処理にまとめてほしい。
- ローカルのバックエンドにつなぐときは、`npm run admin:token`（バックエンドのリポジトリ）で作ったトークンを使える（[development.md](../development.md#管理者apiを呼ぶ)）。

## 3. 運営者名

- 運営者名を入力する欄を用意し、`localStorage` に保持する（ログインと同じ画面でよい）。
- 物資の入庫・配布時に `operatorName` として送る（任意項目）。

## 4. 災害の管理

- `GET /api/v1/disasters/active` でactiveな災害を常に表示する（ヘッダー等）。
  - 現段階はactiveな災害がシステム全体で1件の前提。将来、自治体ごとに災害を分ける場合は、避難所や自治体を指定して取得する形になる。災害の取得はAPIクライアントの1か所にまとめてほしい。
- 災害がない場合は「災害を開始」ボタンを表示し、`POST /api/v1/admin/disasters`（body: `{ "name" }`）を呼ぶ。
- 災害の終了は `POST /api/v1/admin/disasters/:disasterId/close`。**滞在中の全員が自動でチェックアウトされる**ため、確認ダイアログを出す。
- 過去の災害一覧: `GET /api/v1/admin/disasters`。

## 5. 避難所一覧・ダッシュボード

- `GET /api/v1/shelters` で避難所ごとの `currentOccupancy` / `capacity` を表示する。
- `isOverCapacity: true` は警告表示（定員超過でもチェックインは拒否されない）。
- `latitude` / `longitude` があれば地図表示に使ってよい（NULLの避難所もある）。
- 表示の更新は **10秒間隔のポーリング** で行う（WebSocketは提供しない）。

## 6. 避難者一覧

- `GET /api/v1/admin/shelters/:shelterId/checkins?status=active` で滞在中の避難者を表示する。
- `user.householdId` で世帯ごとにグルーピング表示できると望ましい。
- `user` に属性（年齢区分・性別・必要な配慮）が入る。未入力は `null`。
- 避難所ごとの属性別の人数は `GET /api/v1/admin/shelters/:shelterId/checkins/summary` で取得する。個人情報を含まない集計値で、滞在者がいない場合は各項目が0になる。
- 代理チェックアウト: `POST /api/v1/admin/checkins/:checkinId/checkout`。

## 7. 代理チェックイン（受付）

アプリを使っていない人（スマホを持たない人、アプリを入れていない人など）を、避難所の受付で登録する画面。現在人数と物資の計算に入れるほか、到着予測のカバー率（[arrival-forecast.md](../arrival-forecast.md#4-カバー率による補正)）の計算にも使うので、**アプリを使っていない人は全員ここで登録する**運用を前提にしている。

- `POST /api/v1/admin/shelters/:shelterId/checkins`。成功は `201`。
- 一緒に来たグループ（家族など）を1回でまとめて登録する。body は `{ "members": [ {...}, {...} ] }`（1〜20人）。単身なら1人だけを入れる。グループで1つの世帯ができる。
  - 「人数」を入れると、その数だけメンバーの入力欄が出る形を想定している。
- メンバーごとの入力はすべて任意。受付が混んでいるときは、人数だけ（`{}` を人数分）でも登録できるようにする。
  - `name`: 名前。省略・空欄なら、サーバーが「名前未入力」という名前で登録する。避難者一覧でもその名前で返る。
  - 属性: `gender`・`birthYearMonth`・`careNeeds`・`careNeedsOther`（[api.md の属性](../api.md#属性)と同じ。`careNeedsOther` は `careNeeds` に `other` を選んだときだけ入力できる）。性別・生まれた年月・配慮の有無は、分かる範囲で入力してもらえると物資の計算の精度が上がる。
- レスポンスは `{ "householdId", "items": [{ "user", "checkin" }] }`（`items` は送った順）。
- エラー: `404 SHELTER_NOT_FOUND`、`409 NO_ACTIVE_DISASTER`（activeな災害がない。災害を開始するよう案内する）、`400 INVALID_REQUEST`。
- アプリを使っている人は、受付でもアプリでチェックインしてもらう（代理チェックインで登録すると、同じ人が二重に数えられる）。画面に注意書きを出してほしい。
- 帰るときは、避難者一覧から代理チェックアウト（`POST /api/v1/admin/checkins/:checkinId/checkout`）を使う。

## 8. 物資管理

- 在庫一覧: `GET /api/v1/shelters/:shelterId/supplies`（全物資を返し、在庫なしは `quantity: 0`）。
- 入庫: `POST /api/v1/admin/shelters/:shelterId/supplies/:supplyId/in`
- 配布: `POST /api/v1/admin/shelters/:shelterId/supplies/:supplyId/out`
  - body: `{ "quantity": 1以上の整数, "operatorName"?: string, "note"?: string }`
  - `409 INSUFFICIENT_SUPPLY` の場合は「在庫が不足しています」と表示する。
- 入出庫履歴: `GET /api/v1/admin/shelters/:shelterId/supply-transactions`（`disasterId` / `supplyId` で絞り込み可）。
- 在庫一覧もポーリングで更新する。

## 9. 到着予測と物資配分

設計の背景は [arrival-forecast.md](../arrival-forecast.md) を参照。バックエンドで実装されるまでは `501 NOT_IMPLEMENTED` が返るため、`docs/openapi.json` のモック等で先に画面を作れる。

- **到着予測（`GET /api/v1/admin/forecast/arrivals`）**:
  - 避難所ごとに `within30Min` / `within60Min` / `within180Min`（累積）の予測到着人数を表示する。
  - 各時間幅には `observed`（アプリの位置情報から把握できている人数）と `estimated`（カバー率で補正した推定人数）が入る。`coverage`（`rate`・`source`・`sampleSize`）と並べて表示し、**アプリ利用者からの推定値であること**が運営者に分かるようにしてほしい（例: `source === "default"` の間は「初期カバー率による推定」と示すなど）。
  - `currentOccupancy + within180Min.estimated > capacity` となる避難所は、定員超過見込みとして警告表示できると望ましい。
  - 個人の位置情報は返さない（個人の現在地を地図に表示する機能はない）。
- **物資の過不足と移送の提案（`GET /api/v1/admin/forecast/supplies?days=1`）**:
  - 想定日数 `days`（1〜14の整数、初期値 `1`）を画面上で切り替えられるようにする。
  - 避難所ごとの物資について、現在在庫（`currentStock`）・対象人数（`targetCount`）・必要量（`required`）・過不足（`balance`、負なら不足・正なら余剰）を表示する。
  - `transfers` に、余剰のある避難所から不足する避難所への移送の提案（`fromShelter` → `toShelter`、`supply`、`quantity`、`distanceMeters`）が返るので一覧表示する。移送を自動実行するAPIはないため、実際に物資を動かしたときは既存の配布（`out`）・入庫（`in`）で記録する。
- **ポーリング**:
  - 上記2つのAPIは **30秒間隔のポーリング** で更新する。
  - activeな災害がない場合もエラーにはならず、`disasterId: null`・予測人数 `0` で返る。

## 10. 現段階で提供しないもの

- 避難所・物資マスタの作成/編集画面（seedで投入する。余裕があればAdmin CRUDを追加）
- 運営者の個別アカウント・権限管理（Cognito移行後）
