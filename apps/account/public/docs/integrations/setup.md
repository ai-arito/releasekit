# ReleaseKit 外部連携の手順

ReleaseKit は、アカウント・リンク・バナー・更新履歴・エラー監視をまとめて操作するための API と Remote MCP の窓口です。

## はじめに：どれを使うか

| やりたいこと | 使うもの | 認証 |
| --- | --- | --- |
| ゲームやアプリにバナーや更新履歴を表示する | 公開JSON（[バナーの公開JSON](./banner-public-json.md)、[更新履歴の公開JSON](https://logset.releasekit.example.com/docs/public-json.md)） | 不要 |
| Claude や Codex などの AI から操作する | AIと連携（Remote MCP） | ブラウザでログインして許可 |
| 自分のサーバー・CI・スクリプトからバナーや更新履歴を登録する | サークルの外部連携（サーバー間連携） | Client ID と Client secret |
| 他の人に使ってもらうアプリから、その人の権限で操作する | サークルの外部連携（ユーザー許可型） | その人の許可（OAuth） |

ゲームやアプリの本体は、公開JSONのURLを読むだけで済みます。**Client secret をゲームやアプリの本体に入れないでください。** 配布したファイルから取り出され、サークルの管理操作に使われるおそれがあります。外部連携は、サーバーやCI、AIからバナーや更新履歴を登録・管理するためのものです。

公開JSONのURLは、Remote MCP や外部連携から `banner_get_public_url`（バナー）や `logset_list_changelog_outputs`（更新履歴）で取得できます。

公開JSONのURLをそのまま埋め込む代わりに、リンクの固定URL（`https://links.releasekit.example.com/…`）を埋め込むと、あとから読み込み先をビルドし直さずに変えられます。転送のしかた（302・CORS・キャッシュ）とクエリの引き継ぎは [リンクの埋め込みと MCP](./li1-mcp.md) を参照してください。

## AIと連携（Remote MCP）

画面では、アカウントの「AI・アプリの連携」→「AIと連携（MCP）」に同じ手順があります。MCP の URL は次のとおりです。

```text
https://account.releasekit.example.com/mcp
```

接続すると、ブラウザで ReleaseKit にログインし、許可するサークルと権限を選ぶ画面が開きます。OAuth の認可URLやトークンURLを手で設定する必要はありません。

### Claude Code

ターミナルで次のコマンドを実行します。

```sh
claude mcp add --transport http arito https://account.releasekit.example.com/mcp
```

そのあと Claude Code で `/mcp` を開き、「arito」を選んで認証します。ブラウザで ReleaseKit にログインし、許可するサークルと権限を選んでください。

### Claude Desktop・claude.ai

1. 「設定」→「コネクタ」を開き、「カスタムコネクタを追加」を選びます。
2. 名前に「ReleaseKit」、URLに `https://account.releasekit.example.com/mcp` を入力して追加します。
3. 追加したコネクタの「連携」を押し、ブラウザで ReleaseKit にログインして、許可するサークルと権限を選びます。

### Codex

[Codex 向けの手順書](./codex-mcp.md)を Codex に渡してください。登録、OAuth のログイン、接続確認までの手順が書かれています。

### MCP クライアントを作る方へ

OAuth のクライアント登録は、Client ID Metadata Documents と RFC 7591 の Dynamic Client Registration の両方に対応しています。対応している MCP クライアントは、使える方法を自動で選びます。MCP の `initialize` は 2025 年版と 2026 年版のプロトコルの両方を受け付けます。

### 許可の範囲（scope）

- `account.read`：ログインしている人のアカウント情報を読む
- `account.write`：ログインしている人のアカウント設定を変える
- `security.read`：ログイン方法とログイン中の端末を読む
- `security.write`：ログイン方法とログイン中の端末を変える
- `circles.read`：選んだサークルの情報を読む
- `circles.write`：選んだサークルを変更する
- `integrations.read`：サークルの外部連携の設定を読む
- `integrations.write`：サークルの外部連携の設定を変える
- `links.read` / `links.write`：リンクを読む・変える
- `banners.read`：選んだサークルの作品、バナー、公開JSONのURLを読む
- `banners.write`：アカウントの権限の範囲で、選んだサークルのバナーを作成・更新・削除する
- `changelogs.read` / `changelogs.write`：更新履歴の出力と、出力に載せる更新履歴を読む・変える
- `clip.read`：報告の情報、件数、受け取り口、利用権を読む（原文は含みません）
- `clip.raw.read`：報告の原文を読む（原文を確かめる必要があるときだけ求めてください）
- `clip.write`：報告のテキストを受け付け、受け取り口や設定を管理する（`clip.raw.read` は含みません）

### ツールの名前

各サービスのツールは、次の接頭辞で区別します。

- `li1_*`
- `banner_*`
- `logset_*`
- `clip_*`

たとえば `set_work_languages`、`li1_update_link_memo`、`logset_configure_changelog_output`、`clip_create_api_connector` のように使います。`tools/list` の応答に、すべてのツールの最新の入力スキーマと必要な権限が入っています。`li1_*`・`banner_*`・`logset_*`・`clip_*` の呼び出しでは、操作を1つのサークルに限るために `circleId` が必須です。

`logset_list_changelog_outputs` は公開JSONのURLと、発行済みの `li1Url` を返します。出力の固定リンクを作るときは、その出力の `jsonUrl` とサークルを指定して `li1_create_link` を呼び出します。

リンクのツールは `li1_list_links`、`li1_create_link`、`li1_update_link`、`li1_update_link_memo`、`li1_update_link_work`、`li1_delete_link` の6つです。クエリの引き継ぎ（`forwardQuery`）と作品の紐付けを含む使い方は [リンクの埋め込みと MCP](./li1-mcp.md) にあります。

アカウント管理のツールには接頭辞がありません。プロフィールと画像、ログイン方法と端末、許可したアプリの解除、サークルの作成と設定、メンバーと権限グループ、招待、作品とアイコン、サークルの外部連携を扱えます。招待は1件なら `create_circle_invitation`、同じ役割・権限グループ・有効期限・利用回数で最大100件のメールに送るなら `targetEmails` を指定して `create_circle_invitations` を使います。個人のアカウントとセキュリティのツールは、本人が許可した Remote MCP でだけ使えます。サークルの外部連携のトークンは、アカウントの持ち主として操作できません。全体の一覧は `tools/list` で確認してください。

パスキーの追加・削除、ログイン方法の連携・解除、メールアドレスの変更、アカウントの削除の申請のように、本人の端末での確認、メールでの確認、外部サービスでのログインが必要な操作は、ReleaseKit のページのURLを返します。本人がそのURLを開いて操作してください。API や MCP から、こうした本人確認を飛ばすことはできません。

## サークルの外部連携を作る

1. ReleaseKit にログインします。
2. 対象のサークルを開き、「外部連携」を開いて「作成」を押します。
3. 利用方法（「サーバー間連携」か「ユーザー許可型」）、許可する権限、許可する作品を選んで保存します。
   - サーバー間連携：自分のサーバーや CI、スクリプト、AI エージェントから、このサークルとして操作します。多くの場合はこちらです。
   - ユーザー許可型：他の人に使ってもらうアプリで、使う人それぞれに ReleaseKit で許可してもらい、その人の権限の範囲で操作します。リダイレクトURLが必要です。
4. 表示された Client ID と Client secret をコピーし、安全な場所（サーバーの環境変数やシークレット管理）に保存します。
5. 一覧から連携を選ぶと、次のボタンがあります。
   - 「接続情報」：Client ID、トークンURL、操作URL と、そのままコピーして試せる curl の例
   - 「AIでセットアップ」：この連携の設定を書いた Markdown（AI コーディングエージェントに渡す用。secret は含みません）
   - 「再発行」：新しい Client secret を発行します。**今の secret と発行済みのアクセストークンはすぐに使えなくなり、動いているサーバーは新しい secret に差し替えるまで失敗します。**
   - 「無効化」：この連携の認証情報とアクセストークンをすべて止めます。

Client secret が表示されるのは、作成したときと再発行したときの1回だけです。この画面を閉じたりページを移動したりすると、二度と表示できません。ソースコード、コミット、ログ、公開する文書、AI との会話には入れないでください。

## サーバー間連携

Client secret は環境変数やシークレット管理に保存します。

```dotenv
ACCOUNT_ARITO_CLIENT_ID=ari_example
ACCOUNT_ARITO_CLIENT_SECRET=
```

### 1. アクセストークンを取得する

```sh
curl -sS https://account.releasekit.example.com/integration/v1/token \
  --request POST \
  --header 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'grant_type=client_credentials' \
  --data-urlencode "client_id=$ACCOUNT_ARITO_CLIENT_ID" \
  --data-urlencode "client_secret=$ACCOUNT_ARITO_CLIENT_SECRET"; echo
```

応答は `{ "access_token": "...", "token_type": "Bearer", "expires_in": 3600 }` です。アクセストークンは1時間有効です。失敗すると `{ "error": ... }` が返ります。シェルで続けて試すときは、次のように変数に入れると便利です（`jq` を使います）。環境変数が空のときや、トークンを取得できなかったときは、その場でエラーを表示します。

```sh
: "${ACCOUNT_ARITO_CLIENT_SECRET:?ACCOUNT_ARITO_CLIENT_SECRET に Client secret を入れてください}"
ACCOUNT_ARITO_ACCESS_TOKEN="$(curl -sS https://account.releasekit.example.com/integration/v1/token \
  --data-urlencode 'grant_type=client_credentials' \
  --data-urlencode "client_id=$ACCOUNT_ARITO_CLIENT_ID" \
  --data-urlencode "client_secret=$ACCOUNT_ARITO_CLIENT_SECRET" | jq -er '.access_token')" \
  || echo 'アクセストークンを取得できませんでした。Client ID と Client secret、連携が有効かどうかを確かめてください。' >&2
```

### 2. 操作を呼び出す

作品の一覧（`work.view` の権限が必要です）：

```sh
curl https://account.releasekit.example.com/integration/v1/tools/call \
  --request POST \
  --header "Authorization: Bearer $ACCOUNT_ARITO_ACCESS_TOKEN" \
  --header 'Content-Type: application/json' \
  --data '{"name":"list_circle_works","input":{"circleId":"<サークルID>"}}'; echo
```

バナーの作成（「バナーの作成」の権限が必要です）。`media.dataBase64` には画像や動画を Base64 にしたものを入れます。

```sh
curl https://account.releasekit.example.com/integration/v1/tools/call \
  --request POST \
  --header "Authorization: Bearer $ACCOUNT_ARITO_ACCESS_TOKEN" \
  --header 'Content-Type: application/json' \
  --data @- <<JSON
{
  "name": "banner_create_banner",
  "input": {
    "circleId": "<サークルID>",
    "workId": "<作品ID>",
    "priority": 0,
    "startsAt": "2026-10-01T00:00:00+09:00",
    "variants": [
      {
        "locale": "ja",
        "useDefaultContent": false,
        "destinationUrl": "https://example.com/event",
        "media": { "fileName": "event.png", "contentType": "image/png", "dataBase64": "$(base64 < event.png | tr -d '\n')" }
      }
    ]
  }
}
JSON
echo
```

更新履歴の追加（「更新履歴の作成」の権限が必要です）。`outputId` は `logset_list_changelog_outputs` で確認できます。`publishedAt` は UTC のミリ秒で、今より前なら保存と同時に公開JSONへ反映されます。

```sh
curl https://account.releasekit.example.com/integration/v1/tools/call \
  --request POST \
  --header "Authorization: Bearer $ACCOUNT_ARITO_ACCESS_TOKEN" \
  --header 'Content-Type: application/json' \
  --data '{"name":"logset_create_changelog_entry","input":{"circleId":"<サークルID>","outputId":"<出力ID>","version":"1.2.0","channel":"stable","publishedAt":1790000000000,"localizations":[{"locale":"ja","title":"1.2.0","content":"新しいステージを追加しました。"}]}}'; echo
```

サークルID と作品ID は、`list_circles`（Remote MCP）や `list_circle_works` の応答、または「接続情報」の「操作リクエスト」で確認できます。画面では、サークルの「作品」で作品を開いたときのURL（`/app/circles/<サークルID>/works/<作品ID>`）にも含まれます。

## ユーザー許可型

Authorization Code と PKCE（S256）を使います。

1. 43〜128文字の `code_verifier` を作ります。
2. `code_verifier` を SHA-256 でハッシュし、パディングなしの base64url にしたものを `code_challenge` にします。
3. 利用者を認可URLへ移動します。

```text
https://account.releasekit.example.com/integration/authorize
  ?response_type=code
  &client_id=<client_id>
  &redirect_uri=<登録したリダイレクトURL>
  &state=<16文字以上のランダムな値>
  &code_challenge=<code_verifier の SHA-256 を base64url にした値>
  &code_challenge_method=S256
```

4. リダイレクトURLに戻ってきたら、`state` が送ったものと同じか確かめます。
5. 返ってきた `code` をトークンURLで交換します。

```sh
curl https://account.releasekit.example.com/integration/v1/token \
  --request POST \
  --header 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'grant_type=authorization_code' \
  --data-urlencode "client_id=$ACCOUNT_ARITO_CLIENT_ID" \
  --data-urlencode "client_secret=$ACCOUNT_ARITO_CLIENT_SECRET" \
  --data-urlencode "code=$ACCOUNT_ARITO_AUTHORIZATION_CODE" \
  --data-urlencode "redirect_uri=$ACCOUNT_ARITO_REDIRECT_URI" \
  --data-urlencode "code_verifier=$ACCOUNT_ARITO_CODE_VERIFIER"; echo
```

認可コードは5分で期限が切れ、1回だけ交換できます。ユーザー許可型の応答はアクセストークンと更新用トークンを返します。アクセストークンは最大1時間、更新用トークンは初回コード交換から最大30日有効です。更新しても30日の期限は延びません。許可した権限、作品の範囲、メンバーに限るかどうかは、利用者が許可した時点で決まります。あとで設定を変えると今の許可を狭めることはできますが、広げるには利用者にもう一度許可してもらう必要があります。

### アクセストークンを更新する

トークンの組はサーバーへ安全に保存し、同じClient ID・Client secretで更新します。

```sh
curl https://account.releasekit.example.com/integration/v1/token \
  --request POST \
  --header 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'grant_type=refresh_token' \
  --data-urlencode "client_id=$ACCOUNT_ARITO_CLIENT_ID" \
  --data-urlencode "client_secret=$ACCOUNT_ARITO_CLIENT_SECRET" \
  --data-urlencode "refresh_token=$ACCOUNT_ARITO_REFRESH_TOKEN"
```

初回コード交換と更新の応答は `access_token`、`token_type: "Bearer"`、`expires_in`、新しい `refresh_token`、`refresh_expires_in` を含みます。`refresh_expires_in` は初回交換から30日の期限までの残り秒数です。アクセストークンの期限もその期限を超えません。サーバー間連携には更新用トークンを発行しません。

更新用トークンは1回だけ使えます。同じ系列の更新リクエストは直列化し、新しいトークンの組を原子的に保存してから後続の処理を始めてください。使用済みトークンや応答が不明な更新を再送せず、再認証してください。使用済みトークンを再利用すると、その系列の更新用トークンとアクセストークンをすべて失効させます。

更新時には現在のClient secret、利用者の許可、アカウント・サークル・外部連携・プランの状態、メンバー限定の条件を確かめます。各操作では現在の権限・作品の許可範囲も検査します。許可の取消、外部連携の無効化、Client secretの再発行、アカウント削除のあとは更新できません。`INVALID_REFRESH_TOKEN` は再認証が必要です。更新用トークンはURL、ブラウザ保存領域、ログ、ソースコードへ入れないでください。

### 利用者本人の現在のサークル所属

`get_account` の `data.id` が利用者IDです。`get_circle` は、従来の `data.permissions`（外部連携と利用者の許可範囲）に加え、`data.currentMembership` を返します。本人が現在メンバーなら `{ userId, role, permissions, permissionGroupIds }`、サーバー間連携や現在メンバーでない場合は `null` です。他のメンバーの情報は返しません。

`currentMembership.permissions` は本人の権限グループと役割から決まる現在の権限です。外部連携側の設定・許可とは独立しているため、API操作の許可には従来どおり `data.permissions` と各操作の認可を使います。アプリが本人の所属や管理権限を確認するときは、`currentMembership.userId` と `get_account` のIDを照合してください。この新しい応答を前提にするアプリはaccount側を先に更新し、フィールド欠落を認証不可として扱ってください。

## 操作の呼び出しとツール一覧

操作は、アクセストークンを付けて操作URLへ送ります（上の「2. 操作を呼び出す」を参照）。

外部連携の scope は、ReleaseKit で設定した権限から決まります。エラー監視の権限を1つでも付けると `clip.read` が、`clip.raw.view` を付けたときだけ `clip.raw.read` が、エラー監視を変更する権限を付けると `clip.write` が加わります。ほかの権限で原文を読めるようにはなりません。呼び出しのたびに、権限と scope の両方を確かめます。

サークルの外部連携で使える操作：

- 許可したサークルの、サークル・メンバー・権限グループ・作品・外部連携を扱う account のツール
- リンクのツール（`li1_*`）すべて
- バナーと言語のツール（`banner_*`）すべて
- 更新履歴の出力と、出力に載せる更新履歴のツール（`logset_*`）すべて
- 下の「エラー監視のテキスト受付と原文閲覧」にある エラー監視のツール

組み込む前に、最新のツール一覧を取得してください（認証は不要です）。

```sh
curl -sS https://account.releasekit.example.com/integration/v1/tools/list; echo
```

応答は `{ "data": { "catalogVersion": "...", "tools": [...] } }` です。各ツールの入力 JSON Schema、必要な OAuth scope と権限、利用数の数え方、サービス、読み取り専用かどうか、削除などの取り消せない操作かどうかが入っています。応答の ETag を保存し、保存したスキーマを使う前に再確認してください。`catalogVersion` が変わったら、保存したツール定義をすべて捨てて取り直してください。

外部連携は、設定で許可した操作と作品だけを使えます。Integration API と Remote MCP の成功した操作は、サークルの月ごとの利用数の上限を共有します。サークルの「外部連携」画面で、利用者と外部連携ごとの API・MCP の利用数を確認できます。

## エラー

- `401`：Client ID と Client secret、認可コード、アクセストークンを確かめてください。「再発行」や「無効化」をしたあとは、古い secret とトークンは使えません。
- `403`：許可したサークル、権限、作品、メンバー限定、プランの範囲の外です。
- `429`：サークルの API・MCP の月の上限に達しました。

通信の形式は [OpenAPI](https://account.releasekit.example.com/docs/integrations/openapi.json) を、各操作の入力はツール一覧を参照してください。

## セキュリティと応答の上限

Remote MCP は、リクエストのたびにアカウントの状態を確かめます。アカウントの削除を申請すると、本人としてのアクセスはすぐに止まり、本人が許可した OAuth もすべて取り消されます。サークルの外部連携（サーバー間連携）は、作った人のアカウントとは独立して動きます。

書き込みやセキュリティの scope を許可するときは、パスキーでの本人確認が必要です。`revoke_all_access`（本人が許可した Remote MCP のみ、`security.write`）は、ブラウザのログイン、本人が許可した Remote MCP、ユーザー許可型の外部連携の許可をすべて取り消します。サーバー間連携は止まりません。`revoke_all_sessions` はブラウザのログインだけを終了します。

`li1_list_links` と `logset_list_changelog_entries` は、1回に最大100件を返します。続きは `offset`（0、100、200…）を指定して読みます。どのページでも scope とサークル・作品の権限を確かめます。

リンクはサークルごとに最大10,000件のリンクを持てます。更新履歴は出力ごとに最大1,000件、本文とタイトルの合計で10 MiB までです。書き込みの上限を超えると、途中まで書き込むことはせずに競合のエラーを返します。不正なページ指定は拒否します。

バナーの画像・動画のURLは `/public/v2/media/{bannerId}/{locale}` です。公開開始前、公開終了後、削除後は、HEAD や Range のリクエストも含めて404を返します。必ず応答の `mediaUrl` を使ってください。以前の v1 のメディアURLは使えません。公開JSONは `/public/v1/works/{workId}/banners.json` のままです。

### ブラウザのログインの終了範囲

`revoke_session`（本人が許可した Remote MCP のみ、`security.write`）は本人の `sessionId` だけを受け取り、その account のログインと、同じログインから始まったリンク・バナー・更新履歴・エラー監視の認可を終了します。他の端末のログインは終了しません。同じログインに対してもう一度実行しても成功します。他の人のものや存在しない ID は `SESSION_NOT_FOUND` です。

更新履歴の画面の「このサービスからログアウト」は更新履歴だけからログアウトします。「このブラウザーで全サービスからログアウト」は、上と同じ範囲の account のログインを終了します。

## エラー監視の操作

エラー監視（問い合わせや不具合報告の受け付けと整理）の操作の詳細です。

### エラー監視のテキスト受付と原文閲覧

エラー監視は下記の操作をRemote MCPとIntegration APIの同じカタログで公開します。最新の `tools/list` を取得し、`catalogVersion` とETagが変わったら保存した定義を全置換してください。ツール一覧にない名前や入力の形では呼び出せません。

| ツール | OAuth scope | 必要な権限 |
| --- | --- | --- |
| `clip_create_api_connector` / `clip_set_api_connector_status` | `clip.write` | `clip.view` と `clip.connector.manage` |
| `clip_get_api_connector` | `clip.read` | `clip.view` |
| `clip_get_intake_entitlement` | `clip.read` | `clip.view` |
| `clip_receive_clip` | `clip.write` | `clip.view` と `clip.manage` |
| `clip_get_clip` / `clip_count_clips` | `clip.read` | `clip.view` |
| `clip_get_clip_original` | `clip.raw.read` | `clip.view` と `clip.raw.view` |

外部API（Integration API）とRemote MCPからは、どのプランでもエラー監視のすべてのツールを使えます。プランで変わるのは、エラー監視のAI解析の月の件数だけです。

全操作で `circleId` と `projectId`（作品ID）が必要です。受け取り口は `connectorId`（UUID）と `name` を指定して停止状態で作成し、利用権を確認してから `status: active` にします。開始・停止時も現在の作品権限を確認します。

受付には有効な受け取り口の `connectorId`、`externalId`、`externalRevision`、`text` を渡します。`occurredAt` は任意のUTCミリ秒、`reporterId` は任意の接続元報告者IDです。同じ外部IDと改訂の再送は保存済みの結果を返し、異なる本文やメタデータで改訂IDを再利用すると409を返します。JSONは内部認可情報を含め実バイト数で2MiBまでです。

受付成功の `acceptance: stored` は保存完了を表します。`analysisDispatched: false` のとき解析は実行されていません。閲覧には `clipId`、原文の過去改訂には任意の `sourceRevision` を渡します。通常閲覧は原文や外部IDを返しません。原文閲覧は別のscope・権限が必要です。許可外のサークル・作品、停止した受け取り口、失効した認可は拒否します。利用権の取消・期限切れ後も保存済みデータは閲覧権限に従って取得できます。

### 報告・案件の一覧と集計

`clip_list_clips`、`clip_list_cases`、`clip_get_case_metrics` は `clip.read` scope と対象作品の `clip.view` が必要です。すべて `circleId` と `projectId` を指定します。

- `clip_list_clips`: `provider`、`connectorId`、`processingStatus`、`classification`、`receivedFrom`、`receivedBefore` で絞り込みます。混在する連絡も1行で、分類は現在の原文改訂の有効な話題だけが対象です。原文や報告者識別子は返しません。
- `clip_list_cases`: `kind` (`inquiry` / `request` / `bug`)、`status` (`open` / `resolved` / `archived`)、`placement` (`established` / `provisional`) で絞り込みます。
- 一覧の `limit` は1〜100（標準50）。応答の `nextCursor` を次の入力の `cursor` に渡し、nullなら終端です。作品や条件を変更したらcursorを省略します。
- `clip_get_case_metrics`: `caseId` と `window` が必須です。全期間はnull、期間指定は `{ "start": 0, "end": 1000 }` の形式でUTCミリ秒の開始以上・終了未満です。報告数・話題数・識別可能報告者数・匿名報告数・Sentry発生数を区別します。Sentry代表期間の一部だけが重なる場合、時刻不明の発生数を按分せずnullと不足代表件数を返します。

### 設定のプレビューと保存

`clip_get_settings` はサークル共通設定・作品上書き・実効値・適用元・サークル共通と作品それぞれの版と条件プリセットを返します。閲覧は `clip.read` と `clip.view` が必要です。

作品設定は `clip_preview_project_settings` → `clip_apply_project_settings`、サークル共通設定は `clip_preview_circle_settings` → `clip_apply_circle_settings` の順に操作します。`clip.write` に加え、それぞれ `clip.project.settings.manage` / `clip.circle.settings.manage` が必要です。作品限定の権限をサークル共通設定に流用できません。

プレビュー入力は `circleId`、`projectId`、`expectedRevision`、`expectedCircleRevision`、`reason`、`settings`。`settings.inquiryAggregation` と `settings.notificationConditions` は `mode` を `unset` / `inherit` / `disabled` / `override` から選び、`override` の場合だけ `value` を指定します。falseと空の条件配列も明示的な上書きです。条件には複数の種類、件数単位・閾値・期間、独自文章または選択時の版を保持した編集可能なプリセットを指定できます。

保存には返された `previewId` と新しい `requestId`（UUID）を渡します。プレビューは実行者と対象に結び付き、15分で期限切れになります。確認後に対象設定が変わると409で拒否します。サークル設定では影響する作品側の版も照合します。同じrequestId・previewIdの再送は保存済みの結果を返し、別の操作へのID再利用は409です。問い合わせ集約の初期値はOFFで、設定保存だけでは通知や返信を送信しません。

### 案件・個別対応・分類の変更

変更操作は `clip.write` と `clip.view` / `clip.manage` が必要です。先にプレビューで影響を確認し、同じ実行者が15分以内に `previewId` と `requestId` を指定して適用します。保存は版の検査・判断履歴・対象の更新を一つのDBトランザクションで行います。

- `clip_preview_case_status` / `clip_apply_case_status`: `caseId`、`expectedRevision`、`status`（open / resolved / archived）、`reason` を確認します。案件を解決しても個別問い合わせを対応済みにしません。再オープンも理由を伴う明示操作です。
- `clip_preview_inquiry_status` / `clip_apply_inquiry_status`: `itemId`、`expectedItemRevision`、`expectedHandlingRevision`、`status`（unhandled / in_progress / handled）、`reason` を確認します。指定した問い合わせだけを更新します。回答は外部メールで行い、この操作では送信しません。原文改訂・分類・対応状態が変われば409です。
- `clip_preview_classification` / `clip_apply_classification`: `itemId`、`expectedRevision`、`classification`（inquiry / request / bug / spam / out_of_scope）、`reason` を確認します。一話題だけを変更し、旧所属と候補の解除をプレビューに示します。元の報告・原文・他の話題を保持し、以前の個別対応状態を判断履歴へ保存します。旧所属案件はその時点の正式所属から再集計し、未送信の古い配信予定を無効化します。送信済みの結果は削除しません。

### エラー監視の配信候補と送信履歴

`clip_list_pending_deliveries` (`delivery.pending`) は案件イベントから作られた配信候補を返します。`clip_list_delivery_history` (`delivery.history`) は宛先ごとの送信結果を返します。失敗・結果不明の行には エラー監視の理由コード `reason`（例: `sheet_headers_missing:SENTRY_COUNT`、`preparation_timeout`）が入ります。どちらも `clip.read` と対象作品の `clip.view` / `clip.delivery.manage` が必要です。取得後にも現在の権限を検査します。

共通入力は `circleId`, `projectId`, 任意の `limit`（1–100、既定50）, `cursor: { at, id }` です。履歴は `caseId`, `destinationId`, `status`、候補は `ruleId`, `state` で絞り込めます。条件を変更した場合はcursorを省略してください。結果は `{ entries, nextCursor }`、終端のcursorはnullです。履歴は作成時刻、候補は配信可能時刻の降順で、同時刻はID降順です。時刻はUTCミリ秒です。

履歴の状態は `planned`, `in_progress`, `succeeded`, `failed`, `unknown`, `cancelled`。`unknown` は外部結果未確定で、送信済みや再試行可能とは扱いません。候補の状態は `planned`, `expanded`, `cancelled` で、`expanded` は宛先別に展開済みを表し、送信成功ではありません。履歴は案件版・宛先ID・配信先サービス・外部結果ID・再試行時刻、候補は案件版・ルール版・集計窓・配信可能時刻を含みます。本文・宛先アドレス・接続参照・外部エラー原文は返しません。

入力と応答の形は、ツール一覧の `inputSchema` と `outputSchema` で確認できます。これらの参照操作から通知を開始することはありません。

### エラー監視の配信ルールの停止状態での保存

`clip_get_delivery_rule` / `clip_preview_delivery_rule` / `clip_apply_delivery_rule` は、同じ作品の配信ルールを取得・確認・保存します。取得は `clip.read`、変更は `clip.write`、すべてに `clip.view` と `clip.delivery.manage` が必要です。

プレビューには `ruleId`, `expectedRevision`（新規は0）, `expectedConfigurationDigest`, `reason`, `draft` を指定します。draftは `condition`, `trigger`, `schedule`, `destinationIds`, `sendEmptyDigest` です。通知契機は `every_addition`, `important_changes`, `digest`。時刻は `{kind:"immediate"}`, `{kind:"interval",intervalMinutes,anchorAt}`, `{kind:"daily",time,timeZone}`, `{kind:"weekly",time,timeZone,weekdays}` から指定します。timeはHH:mm、weekdaysは月曜1〜日曜7で重複不可、間隔は1〜525600分、宛先は作品内の非失効宛先を最大20個まで指定できます。定期一覧の即時配信は指定できません。空一覧の配信はdigestにだけ指定できます。

プレビューは以前と保存後のルールを返し、有効期限は15分です。applyには同じ実行者の `previewId` と冪等な `requestId` を渡します。ルール版、サークル・作品の設定版、宛先版・状態を保存時に再検査します。送信中の結果がある場合は409で拒否します。保存は必ず停止状態となり、古い配信待ち・再試行予定を取り消します。送信済み・結果不明の履歴は保持します。この保存プレビューは送信開始の承認ではありません。

### エラー監視の配信時刻のプレビュー

`clip_preview_delivery_schedule` (`delivery.schedule.preview`) は `circleId`, `projectId`, `schedule`, `from` を受け取り、基準UTCミリ秒以降の配信時刻を `occurrences` に最大3回返します。即時の場合は基準時刻の1回だけです。`clip.read` と `clip.view` / `clip.delivery.manage` が必要です。入力を保存せず、送信もしません。ルール保存のプレビューにも `nextOccurrences` として同じ計算結果を含めます。

境界は基準時刻以上です。間隔は指定anchorAtからの固定間隔、日次・週次はISO暦で指定タイムゾーンの現地時刻を使います。存在しない現地時刻・日付はその回を飛ばします。同じ時刻が2回存在する日は早い方の1回だけを採用します。この方針は応答のpolicyにも含まれます。次の候補探索は最大14日先までに制限し、日時範囲超過時は422を返します。

### エラー監視の話題の所属変更

`clip_preview_membership` (`membership.preview`) と `clip_apply_membership` (`membership.apply`) で、1つの話題を同じ作品・同じ種類の未解決案件へ移動します。未所属からの割り当ても可能です。`clip.write` と対象作品の `clip.view` / `clip.manage` が必要です。

プレビュー入力は `itemId`, `expectedItemRevision`, `expectedMembershipRevision`, `source`, `target`, `reason` と作品スコープです。source/targetは `{caseId,expectedRevision}`、未所属ならsourceとexpectedMembershipRevisionを両方nullにします。話題一覧のmembershipRevision/caseRevisionを指定できます。移動先が解決済み・保管済みなら拒否し、自動再オープンは行いません。

プレビューは移動元・先の版、解除する候補数、理由を返します。applyは15分以内の同じ実行者のpreviewIdとrequestIdで実行し、原文・話題・所属・候補集合・両案件の版を再検査します。変更は原子的で、片側だけに所属した状態を残しません。元の報告・原文・他の話題と、独立した個別対応状態は維持します。保存後の所属は手動判断として保護します。不具合は症状での所属であり、関係する案件の原因確認は未確認に戻します。両案件へ変更イベントを記録し、古い未送信・再試行予定を取り消します。

### エラー監視の所属変更の履歴と取り消し

`clip_list_membership_history` (`membership.history`) は、作品スコープとitemIdから移動履歴を取得します。limitは1〜100、既定50。cursorは `{at,id}`、応答は `{entries,nextCursor}` です。理由、日時、移動元・先、変更後の話題版を返し、原文や内部スナップショットは返しません。`clip.read` と `clip.view` / `clip.manage` が必要です。

`clip_preview_membership_undo` (`membership.undo.preview`) には履歴のdecisionId、expectedItemRevision、reasonを指定します。`clip_apply_membership_undo` (`membership.undo.apply`) は同じ実行者の未使用previewIdとrequestIdを受け取ります。変更には `clip.write` と同じ作品の `clip.view` / `clip.manage` が必要です。

元の所属・候補・集約制御・原因確認状態を新しい版として復元します。その後に更新された個別対応状態は維持します。原文・話題・現在の所属・移動元と先・候補先が変わった場合は409で拒否し、部分的に復元しません。古い候補の版を無条件に現在へ付け替えることはありません。送信済み・結果不明の外部配信履歴は保持し、未送信の古い予定は取り消します。この操作の対象は所属変更です。

確認対象の内部スナップショットは最大1,800,000バイトです。超過する操作は413を返し、対象を分ける必要があります。プレビューを保存するだけでは取り消しを実行しません。


### 分類訂正・状態変更の応答

応答はツール一覧の `outputSchema` と照合し、未知の状態や定義外のフィールドを含む応答は返しません。保存時と冪等キーによる再取得時も同じschemaで検証します。

分類訂正の確認結果は変更前後の分類、解除する所属・候補数、個別対応状態への影響を含みます。変更前は未分類も扱えます。保存結果は話題ID、新しい版、分類、判断ID、解除した案件IDを返します。訂正した案件の古い未送信・失敗後の再送予定を取り消し、送信済み・結果不明・送信中の記録は保持します。

案件状態の確認結果は `inquiryHandlingChanged: false`、個別対応状態の確認結果は `replyChannel: "external_email"` と `sendsReply: false` を含みます。保存結果は対象ID、新しい状態と版、判断IDです。


### 宛先別の実行経過

`clip_list_delivery_attempt_history` (`delivery.attemptHistory`) は作品スコープ、attemptId、任意のlimit（1〜100、既定50）とcursor（履歴sequence）を受け取ります。必要な権限は `clip.read` と対象作品の `clip.view` / `clip.delivery.manage` です。履歴は新しいsequence順で、試行回数、実行確保・送信開始・成功・失敗・結果不明・取消、日時、再試行予定、外部結果ID、エラー監視の理由コード（`reason`）を返します。本文・宛先アドレス・接続情報・providerエラー本文は返しません。対象がない場合は404です。

実行台帳のleaseは60秒です。送信開始前にleaseが切れた処理は再試行できます。送信開始後のlease切れや不明な送信結果は自動再送せず、結果不明として保持します。未送信が確認できた再試行可能な失敗は、provider指定の待機時間と指数backoffの長い方を使い、最大5試行までとします。DBの状態遷移と実行履歴は同じトランザクションで記録されます。


### 通知メールの宛先と接続情報

`clip_list_delivery_destinations` / `clip_get_delivery_destination` は対象作品の配信先を返します。必要な権限は `clip.read` と `clip.view` / `clip.delivery.manage`。一覧は既定50件・最大100件、cursorは直前ページの末尾IDです。応答は宛先ID、版、名前、メール宛先、差出人、利用状態で、APIトークンは含みません。

`clip_preview_delivery_destination` / `clip_apply_delivery_destination` は `clip.write` と対象作品の `clip.view` / `clip.delivery.manage` / `clip.connector.manage` が必要です。previewにはdestinationId、expectedRevision（新規は0）、reasonとdraftを指定します。draftはprovider=email、name、recipient（1アドレス）、connection={accountId,fromEmail,fromName?,apiToken}。Cloudflareの送信可能なドメインとメール送信権限のあるAPIトークンが必要です。更新時も接続情報を明示します。

プレビューには旧/新の宛先・差出人と停止状態を返し、送信は行いません。秘密の接続情報はプレビュー保存前に暗号化し、応答・公開schemaの例・実行結果にはトークンを含めません。applyには同一実行者の15分以内のpreviewIdとrequestIdを指定します。保存は停止状態で行い、関連ルールを停止して古い未送信予定を取り消します。送信中の宛先変更は409、送信済み・結果不明の記録は保持します。有効化とは別操作です。

暗号化した設定は作品・宛先・版に結び付け、別作品や別版の設定として復号しません。通知メールは宛先ごとに1通で、Cc/Bccや問い合わせへの返信送信は追加しません。

### 通知条件の確認

`clip_preview_delivery_condition` は `circleId`、`projectId`、`caseId`、`expectedRevision`、`eventId`（更新イベントを指定しない場合は `null`）、`condition` を受け取ります。`clip.view` と `clip.delivery.manage`、外部呼び出しでは `clip.write` が必要です。確認結果を記録する操作であり、送信は行いません。

`condition` は `kinds`、`statuses`、`urgency`、`events`、`count`、`semantic` をすべて明示します。種類以外の条件を指定しない場合は `null` とします。`statuses` は `open` / `resolved` / `archived`、`urgency` は `urgent` / `normal` です。`events` は `case_created`、`clip_added`、`classification_corrected`、`membership_changed`、`reporter_threshold_reached`、`became_urgent`、`important_information`、`status_changed`、`recurrence_candidate` から重複なく選びます。

結果には全体の `verdict`（`match` / `no_match` / `unknown`）、条件ごとの判定理由、集計単位・期間・値、案件版、原文・所属のダイジェスト、設定のダイジェスト、確認時刻を返します。条件は AND で評価し、不一致が一つでもあれば `no_match`、不一致がなく未判定があれば `unknown` です。確認中に対象が変わった場合は 409 を返すため、案件を再取得して確認してください。

数値条件は話題数を連絡数や人数に置き換えません。緊急性・自然言語条件は、根拠付きの判定結果がない間は `unknown` を返します。予算が不明・未設定・上限到達・費用未確認の場合はその理由を返し、この操作から有料 AI を呼び出しません。`match` は配信開始の承認ではありません。

### 通知ルールの一覧と編集

`clip_list_delivery_rules` は `circleId`、`projectId` を指定し、作品内のルールを ID 昇順で取得します。`activation` は `disabled` / `enabled`、`limit` は標準50件・最大100件、続きは返された `nextCursor` を `cursor` に指定します。絞り込みを変える場合は `cursor` を省略してください。応答の `entries` は `clip_get_delivery_rule` と同じ形式です。`clip.view` と `clip.delivery.manage`、外部呼び出しでは `clip.read` が必要です。

配信画面の「通知ルール」では、新規作成と既存ルールの編集ができます。条件のプリセットを選ぶと条件を置き換えます。文章の編集はプリセット原文と別に保存されます。ルールの保存には変更理由と事前確認が必要で、保存後は停止状態です。定期一覧に即時配信を指定することはできません。保存内容の確認後にルール・設定・宛先が変わった場合や、対象ルールが送信中の場合は競合として拒否します。保存だけでは配信を開始しません。

### 配信先の利用開始・停止

`clip_preview_delivery_destination_status` に `circleId`、`projectId`、`destinationId`、`expectedRevision`、`status`（`enabled` / `disabled`）、`reason` を渡し、宛先・差出人・変更後の状態を確認します。`clip_apply_delivery_destination_status` で同じ作品の `previewId` と一意な `requestId` を指定して適用します。両操作には `clip.view`、`clip.delivery.manage`、`clip.connector.manage` と外部呼び出しの `clip.write` が必要です。

変更時は関連ルールを停止し、古い未送信予定を取り消します。送信済み・結果不明の履歴は残します。送信処理中や確認後に版が変わった場合は409となり、部分更新はしません。無効化済みの配信先は利用開始できません。宛先を利用可能にするだけでは送信せず、ルール側の開始確認が別途必要です。

### 実案件で通知ルールの開始を確認

`clip_preview_delivery_rule_activation` は作品、`ruleId` / `expectedRevision`、確認用の `caseId` / `expectedCaseRevision`、`eventId`（指定しない場合null）を受け取ります。利用可能な宛先が必要です。実案件の本文、宛先、条件ごとの判定を返し、確認時点では開始・送信しません。本文の既定範囲は案件名・状態・件数・認証付きリンクです。

`clip_apply_delivery_rule_activation` に作品、`previewId`、一意な `requestId`、`acknowledgePublication: true` を指定すると、確認した宛先への公開を承認してルールを有効にします。確認は15分有効で、実行主体を保存します。設定・ルール・案件・原文・所属・宛先・ルール宛先の関係が変わっていれば409で拒否します。返された `nextAt` は定期実行の次回時刻（即時型ではnull）です。この呼び出し自体では送信しません。未判定の条件を一致と扱うことはありません。両操作には `clip.view`、`clip.delivery.manage` と外部呼び出しの `clip.write` が必要です。

定期実行・送信計画への接続は実装中です。開始状態の保存を、実配信の完了と扱わないでください。

配信画面の「通知ルール」→「配信開始を確認」から、実案件を選んで開始確認できます。宛先・件名・本文・通知契機・時刻・条件判定を確認し、公開同意にチェックを入れるまで開始ボタンは無効です。競合が返った場合は一覧を読み直して確認・同意をやり直します。確認用案件の不一致や不明を、条件一致と表示することはありません。

エラー監視の `clip_preview_membership` は、既存案件への移動先 `{caseId, expectedRevision}` に加え、新規案件への分離先 `{title, placement}` を受け付けます。作品・話題・所属の期待改訂と理由を指定し、プレビュー後に `clip_apply_membership` を実行します。個別問い合わせの対応状態は保持され、分離も所属履歴から取消を確認できます。

### 保存前の通知条件サンプル

`clip_sample_settings_condition`（`settings.condition.sample`）は、`clip_preview_delivery_condition` と同じ入力形式で、保存前の `condition` を指定した案件の現改訂に対して判定します。`clip.write` と対象作品の `clip.view` / `clip.delivery.manage` が必要です。設定は保存せず、通知も送りません。

文章条件・緊急性を指定するとAIへの要求が発生します。原文根拠・案件版・設定版・編集条件・モデルが同じ要求は保存済み結果を再利用し、結果不明の要求を別IDで再発注しません。件数と期間はコードで評価します。情報不足、根拠の矛盾、解析停止、利用期間停止、接続未設定、予算停止では `unknown` を返します。権限喪失や対象の改訂競合はエラーです。原文・根拠の引用文・費用は応答へ含みません。

Integration APIでは `/integration/v1/tools/call` へ `{name:"clip_sample_settings_condition",input:...}` を渡します。`clip_get_case` は `events` に案件の現改訂の更新ID・種類・時刻を最新100件まで、`eventsHasMore` に続きの有無を返します。原文やイベント本文は返しません。ここから選んだ更新IDを `eventId` に指定できます。`eventId` が必要な更新条件を指定しても `eventId:null` の場合は、その更新条件を `unknown` とします。

### 処理状況と利用量

`clip_get_operation_usage`（`operations.get`）は `circleId` と `projectId` を受け取り、その作品の累計を返します。`clip.read` と `clip.view` / `clip.manage` / `clip.delivery.manage` がすべて必要です。Integration APIは `/integration/v1/tools/call` へ `{name:"clip_get_operation_usage",input:{circleId,projectId}}` を渡します。

受信は受付台帳の一意な報告数と原文改訂数、分類・集約はJob、通知予定はoutbox、宛先別送信は送信履歴、AIはAI要求台帳から集計します。話題分割や複数宛先展開で受信報告数は増えません。送信回数には失敗・結果不明の送信開始も含みます。応答の `ai.meteringStartedAt` 以降の送信・結果再利用・入力/出力トークンを記録し、以前の未計測要求は `unmeteredRequests` に分離します。トークン数は記録済み結果の合計で、未確定結果や画像枚数・動画時間を0として推定しません。

共通AI予算、原価、残額を取得する操作はありません。障害・復旧通知の送信や通知履歴の作成も行いません。停止理由と詳細は既存のJob・配信履歴の操作で確認できます。


エラー監視の入力設定・データ管理も同じカタログを使用します。`clip_forms_input_*`、`clip_sentry_input_*`、`clip_email_input_*`、`clip_discord_input_*` は作品を固定した接続設定です。秘密値は設定要求だけに含め、一覧応答へ返しません。`clip_media_preview` / `clip_media_apply` は対象添付と範囲を確認してから、`acknowledgeMediaSending=true` でGeminiへの送信を承認します。共通AI予算を回避できません。

`clip_data_export` は `table` と `afterRowId` で関連ID付きデータを分割取得します。原文を含むため `clip.raw.read` scopeと原文閲覧権限が必要です。`clip_data_delete_preview` / `clip_data_delete_apply` は全改訂・添付・案件と通知への影響を確認し、`acknowledgeExternalCopiesRemain=true` で明示削除します。外部送信済みコピーを削除したことにはなりません。

`clip_topic_manual_preview` は原文から選んだUnicodeコードポイント範囲を確認し、`clip_topic_manual_apply` はAIを使わずに話題を作って手動分類します。媒体previewと手動話題previewは原文/添付名を返すため `clip.raw.read`、applyは `clip.write` が必要です。案件/話題の手動緊急性は `clip_urgency_*`、案件統合と統合全体の取消は `clip_case_merge_*` を使います。各applyは同一利用者の未失効previewと現在の作品権限を検査します。

API添付は本文の `clip_receive_clip` 後に `clip_api_attachment_prepare` へ接続ID・報告ID（`clipId`）・原文改訂・要求UUID・添付名・Content-Type・バイト数を渡します。返された15分有効の秘密URLへPUTしてください。上限は100,000,000 bytes、1改訂50添付です。接続停止・現在の権限・利用権をPUT時にも検査します。添付の保存は媒体AIへの送信を許可しません。

種類別の自動分類と要望・不具合の自動集約をサークル/作品設定で保存できます。問い合わせ集約は引き続き初期OFFです。設定変更で過去の一括再処理を起動しません。`clip_clip_reanalyse_preview` / `clip_clip_reanalyse_apply` で現在の設定による本文再解析を確認でき、applyは `acknowledgeAiProcessing=true` を要求します。手動判断・所属・候補を含む本文の話題は自動置換しません。

### 話題の手動判断と候補の除外

`clip_review_history` は `circleId`・`projectId`・`itemId` と任意のcursorで分類訂正・保留の履歴を取得します。`clip_review_undo_preview` は `decisionId`・`expectedRevision`・`reason` で取消内容を確認し、`clip_review_undo_apply` は同じ作品の `previewId`・`requestId` で適用します。

`clip_review_reject_preview` は `itemId`・`expectedRevision`・`candidateId`・`expectedCandidateRevision`・`reason` で、類似候補を別件として除外する影響を確認します。`clip_review_reject_apply` は `previewId`・`requestId` で確定します。古い話題・候補の版を使った操作は競合として拒否されます。いずれも現在の `clip.view` と `clip.manage` 権限が必要です。履歴は参照操作、preview/applyは書込scopeを要求する操作であり、原文取得権限は付与しません。

これら5操作の入力・出力の形は、最新の `tools/list` で確認してください。
