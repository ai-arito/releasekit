# リンク（li1.arito）の API・Remote MCP

リンク（li1.arito）の固定リンク（`links.releasekit.example.com/{コード}`）は、account.arito の外部連携から一覧・作成・更新・削除できます。API と Remote MCP の入口は account.arito にまとめています。認証の取り方、scope、トークンの扱いは [account.arito 外部連携の手順](https://account.releasekit.example.com/docs/integrations/setup.md) が正です。この文書はリンクのツールに関する補足です。

ゲームやアプリに固定URLを埋め込むときの応答（302・CORS・キャッシュと反映時間・クエリの引き継ぎ・エラー）は [ゲーム・アプリに埋め込むとき](https://li1.releasekit.example.com/guide/embed) を参照してください。

## 入口

- Remote MCP：`https://account.releasekit.example.com/mcp`（Claude・Codex などの AI から。ブラウザで account.arito にログインして許可します）
- API：`https://account.releasekit.example.com/integration/v1`（サーバーや CI から。account.arito でサークルの「API 連携」を開き、サーバー間連携を作ります）

**シークレットキーやアクセストークンをゲームやアプリの本体に入れないでください。** ゲーム本体は固定URLを読むだけにします。

## scope とサークルの権限

- `links.read`：固定リンクを読む。サークルの権限 `link.view` が必要です
- `links.write`：固定リンクを作成・更新・削除する。`links.read` と、操作に応じて `link.create`・`link.update`・`link.delete` が必要です

権限はサークルごとに確かめます。管理画面と同じ回数制限がかかります。

## ツール

どのツールも `circleId`（操作するサークルのID）が必要です。最新の入力スキーマは `tools/list`（`https://account.releasekit.example.com/integration/v1/tools/list`）が正です。

| ツール | 入力 | 内容 |
| --- | --- | --- |
| `li1_list_links` | `offset`、`workId`、`query` | 固定リンク、リンク先、メモ、紐付けた作品、クエリ引き継ぎの設定を最大100件返します。続きは `offset` を100ずつ増やして読みます。`workId` で作品、`query` でコード・リンク先URL・メモ・作品名を絞り込みます（200文字以内）。運営者が転送を止めたリンクは `suspended: true` です |
| `li1_create_link` | `destinationUrl`、`forwardQuery`、`workId` | 固定URLを作ります。作った直後から転送されます。サークルごとに10,000件までです |
| `li1_update_link` | `linkId`、`destinationUrl`、`forwardQuery` | 固定URLを変えずに、リンク先とクエリ引き継ぎのどちらか・両方を変えます。応答の `previousDestinationUrl` で元に戻せます。links.releasekit.example.com の転送は通常5分以内に切り替わります |
| `li1_update_link_memo` | `linkId`、`memo` | 管理用のメモ（1行、200文字以内）を変えます |
| `li1_update_link_work` | `linkId`、`workId` | 紐付ける作品を変えます。`null` で外します。リンクのサークルの作品に限ります |
| `li1_delete_link` | `linkId` | 固定リンクを削除します。取り消せず、固定URLは404になります。呼ぶ前に必ず利用者に確認してください |

### クエリの引き継ぎ（`forwardQuery`）

`true` のとき、固定URLに付いたクエリのうち、リンク先に無いキーだけをリンク先へ追加します。リンク先にすでにあるキーは上書きしません。既定は `false` で、固定URLのクエリは捨てます。

バナーの公開JSONを `?locale=ja` 付きでリンク先にすると、ゲームから `locale` を変えられません。言語を切り替えるときは、リンク先から `locale` を外して `forwardQuery: true` にし、ゲーム側で必ず `locale` を付けます。

## 例：リリース時にリンク先を差し替える

```sh
curl https://account.releasekit.example.com/integration/v1/tools/call \
  --request POST \
  --header "Authorization: Bearer $ACCOUNT_ARITO_ACCESS_TOKEN" \
  --header 'Content-Type: application/json' \
  --data '{"name":"li1_update_link","input":{"circleId":"<サークルID>","linkId":"<リンクID>","destinationUrl":"https://logset.releasekit.example.com/o/<publicId>.json"}}'; echo
```

`linkId` は `li1_list_links` の応答で確認します。アクセストークンの取り方は account.arito の手順を参照してください。

## 接続の確かめ方

1. `https://account.releasekit.example.com/mcp` に接続します。
2. ブラウザで account.arito の許可を済ませます。
3. `li1_list_links` を呼びます。
4. 許可したサークルと操作だけが使えることを確かめます。

アクセストークンをソースコード、コミット、ログ、公開する文書、AI との会話に入れないでください。
