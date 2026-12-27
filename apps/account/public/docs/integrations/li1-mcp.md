# ReleaseKit リンクの埋め込みと MCP

ReleaseKit のリンクは、あとからリンク先を変えられる固定URL（`https://links.releasekit.example.com/{7文字のコード}`）を作るサービスです。ゲームやアプリには固定URLを埋め込み、リンク先（バナーや更新履歴の公開JSON、お知らせのページ、ストアのページなど）はリンクの画面や Remote MCP・外部連携から差し替えます。

## ゲームやアプリに埋め込む

公開JSONのURLを直接埋め込む代わりに、そのURLをリンク先にした固定URLを埋め込むと、ビルドし直さずに読み込み先を変えられます。

```text
ゲーム → GET https://links.releasekit.example.com/AbC123x → 302 → https://banner.releasekit.example.com/public/v1/works/{作品ID}/banners.json?locale=ja
```

- 固定URLは `302` と `Location` でリンク先へ転送します。認証もCookieも使いません。`GET` と `HEAD` に対応します。
- すべての応答に `Access-Control-Allow-Origin: *` が付き、`OPTIONS` には `204` を返します。WebGL やWebサイトの `fetch` でもリダイレクトを追えます。リダイレクト先を読めるかどうかは、リダイレクト先のCORSで決まります（バナーと更新履歴の公開JSONは `*` です）。
- プリフライトでは、`Access-Control-Request-Headers` に書かれたヘッダーをそのまま `Access-Control-Allow-Headers` で許可します。独自のリクエストヘッダー（`X-Game-Version` など）を付けた `fetch` も通ります。
- ブラウザやアプリには `Cache-Control: no-store` で返すので、転送先が端末に残ることはありません。CDNには最長1時間キャッシュし、リンク先を変えると通常1分以内に新しいリンク先へ切り替わります。
- 転送できないときは、ふだんはHTMLのページを返します。リクエストの `Accept` に `application/json` を明示し、`text/html` を同じかより高い優先度で明示していないときだけ、JSON（`{"error":{"code":"…","message":"…"}}`）で返します。`Accept` が `*/*` だけ（`fetch` の既定）ならHTMLです。応答には `Vary: Accept` が付きます。
- 転送できないときは、前回の内容や既定の表示を使う作りにしてください。

| 状態 | JSONの `code` | 意味 |
| --- | --- | --- |
| 404 | `LINK_NOT_FOUND` | コードが存在しないか、リンクが削除されています。 |
| 410 | `LINK_STOPPED` | 運営者がリンクを停止しました。 |
| 410 | `LINK_UNAVAILABLE` | サークルが削除の手続き中です。 |
| 429 | `RATE_LIMITED` | CDNのキャッシュに当たらない読み込みが、同じIPアドレスから多すぎます（1分に120回まで）。`Retry-After`（秒）のあとに読み直してください。`Access-Control-Expose-Headers: Retry-After` が付くので、ブラウザのスクリプトからも読めます。 |

詳しい埋め込み方は、リンクの[ゲーム・アプリに埋め込むときのガイド](https://li1.releasekit.example.com/guide/embed)を参照してください。

### クエリの引き継ぎ（forwardQuery）

リンクごとに「クエリを引き継ぐ」（`forwardQuery`）を設定できます。既定はオフで、固定URLに付けたクエリは捨てます。オンにすると、固定URLに付いたクエリのうち、リンク先に無いキーだけをリンク先へ追加します。**リンク先にすでにあるキーは上書きしません。**

| リンク先 | 固定URL | 転送先 |
| --- | --- | --- |
| `https://example.com/news` | `links.releasekit.example.com/AbC123x?platform=steam` | `https://example.com/news?platform=steam` |
| `https://example.com/news?platform=web` | `links.releasekit.example.com/AbC123x?platform=steam&lang=ja` | `https://example.com/news?platform=web&lang=ja` |

バナーの公開JSONのように `locale` を必ず付けるURLでは、次のどちらかにします。

- 言語ごとに固定URLを分け、リンク先に `locale` を入れる（バナーの管理画面で発行する固定URLはこの形です）。
- 1つの固定URLを全言語で使うときは、リンク先に `locale` を入れずに「クエリを引き継ぐ」をオンにし、ゲームから必ず `?locale=` を付けて読む。リンク先に `locale=ja` が入っていると、ゲームから `?locale=en` を付けても `ja` のままです。

## Remote MCP・外部連携から操作する

固定リンクの一覧・作成・変更・削除は、ReleaseKit の Remote MCP（`https://releasekit.app/mcp`）と Integration API のツールで行います。接続と認可の手順は[外部連携の手順](./setup.md)を参照してください。

### 許可の範囲とサークルの権限

- `links.read`：固定リンクを読む。サークルの権限「リンクの閲覧」（`link.view`）が必要です。
- `links.write`：固定リンクを作る・変える・削除する。`links.read` と、操作に応じたサークルの権限が必要です。

| ツール | サークルの権限 |
| --- | --- |
| `li1_list_links` | `link.view` |
| `li1_create_link` | `link.create` |
| `li1_update_link`・`li1_update_link_memo`・`li1_update_link_work` | `link.update` |
| `li1_delete_link` | `link.delete` |

### ツール

どのツールでも、操作するサークルの `circleId` が必須です。

- `li1_list_links`：固定リンク、今のリンク先、メモ、クエリの引き継ぎ（`forwardQuery`）、紐付けた作品を、新しい順に最大100件返します。`workId`（作品）と `query`（コード・リンク先URL・メモに含まれる文字列）で絞り込めます。続きは `offset`（0、100、200…）で読みます。運営者が転送を止めたリンクは `suspended` が `true` です。
- `li1_create_link`：固定リンクを作ります。`destinationUrl`（リンク先。`https://` は省略可）が必須で、`forwardQuery`（既定 `false`）と `workId`（そのサークルの作品）を指定できます。サークルごとに10,000件まで作れます。
- `li1_update_link`：固定URLを変えずに、`destinationUrl` か `forwardQuery`（どちらか1つ以上）を変えます。応答の `previousDestinationUrl` を使えば、変更前のリンク先に戻せます。
- `li1_update_link_memo`：管理用のメモ（1行、200文字以内）を変えます。
- `li1_update_link_work`：紐付ける作品を変えます。`workId` に `null` を指定すると紐付けを外します。
- `li1_delete_link`：固定リンクを削除します。削除した固定URLは通常1分以内に404になり、元に戻せません。呼び出す前に、利用者に確認してください。

`li1_update_link_memo`・`li1_update_link_work` は固定URLとリンク先を変えません。入力の詳しいスキーマは `tools/list` の応答で確認できます。

### 更新履歴の出力を固定URLで配る

`logset_list_changelog_outputs` は、出力ごとの公開JSONのURL（`jsonUrl`）と、発行済みの固定URL（`li1Url`）を返します。更新日時の新しい順に最大100件を返します。続きは `offset`（0、100、200…）で取得できます。`workId` を指定すると、その作品の出力だけを取得できます。まだ固定URLがない出力は、その `jsonUrl` をリンク先にして `li1_create_link` を呼び出します。

### 確認のしかた

1. `https://releasekit.app/mcp` に接続し、ブラウザで許可します。
2. `li1_list_links` を呼び出します。
3. 許可したサークルのリンクだけが返ることを確かめます。

アクセストークンを、ソースコード、コミット、ログ、公開する文書、AIとの会話の履歴に書き写さないでください。
