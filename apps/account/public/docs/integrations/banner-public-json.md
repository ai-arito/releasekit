# バナーの公開 JSON 仕様

作品で表示中のバナーを、ゲームやアプリ、Webサイトから取得するための公開JSONです。認証は不要です。

## URL

```text
GET https://banner.releasekit.example.com/public/v1/works/{作品ID}/banners.json?locale={言語}
```

- `{作品ID}` は ReleaseKit の作品のID（UUID）です。
- `locale` は必須です。作品に登録した言語（`ja`、`en`、`zh-Hant` など BCP 47 形式）を1つ指定します。
- `GET` と `HEAD` に対応します。ほかのサイトからも読み込めます（CORS 対応、`Access-Control-Allow-Origin: *`）。

### URL の確かめ方

- バナーの管理画面で作品を選ぶと、上部の「公開JSON」にこの URL がそのまま表示されます。言語を切り替えて「コピー」を押すと、その言語の URL をコピーできます。
- ReleaseKit で、サークルの「作品」から作品を開いたときの URL（`/app/circles/{サークルID}/works/{作品ID}`）の最後の部分が作品IDです。
- Remote MCP や外部連携からは `banner_get_public_url`（作品と言語を指定）や `banner_list_works` で取得できます。

### 固定URLで包む（リンク）

ゲームやアプリには、この URL をリンク先にしたリンクの固定URL（`https://links.releasekit.example.com/…`）を埋め込むこともできます。固定URLは `302` で転送し、CORS（`Access-Control-Allow-Origin: *`）にも対応しているので、WebGL などの `fetch` でもそのまま読めます。あとから読み込み先を変えるときは、ビルドし直さずにリンクでリンク先を変えるだけで済みます。

- 言語ごとに固定URLを分けるときは、リンク先に `locale` を入れます。
- 1つの固定URLを全言語で使うときは、リンク先に `locale` を入れずにリンクの「クエリを引き継ぐ」をオンにし、ゲームから `?locale=` を付けて読みます。リンク先に `locale` が入っていると、ゲームから付けた `locale` では上書きされません。`locale` を付け忘れると、この公開JSONは `400 INVALID_LOCALE` を返します。

転送とキャッシュの詳しい動きは [リンクの埋め込みと MCP](./li1-mcp.md) を参照してください。

## 応答

```json
{
  "banners": [
    {
      "mediaType": "image",
      "mediaUrl": "https://banner.releasekit.example.com/public/v2/media/0b6f.../ja?v=1790000000000",
      "destinationUrl": "https://example.com/event"
    }
  ]
}
```

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `banners` | 配列 | 今表示するバナー。表示する順（優先度の順）に並んでいます。 |
| `banners[].mediaType` | `"image"` または `"video"` | 画像か動画か。 |
| `banners[].mediaUrl` | 文字列（URL） | 画像・動画のURL。バナーを差し替えると URL も変わります。 |
| `banners[].destinationUrl` | 文字列（URL） | バナーを押したときに開くURL。 |

- 作品のバナーと、サークル共通のバナーの両方が入ります。
- 表示期間の前と後のバナーは入りません。期間の始まりと終わりは配信側で切り替わるので、ゲーム側で日時を比べる必要はありません。
- 表示するバナーがないとき、作品が見つからないとき、作品に登録していない言語を指定したときは、`{ "banners": [] }` を返します。

## エラー

| 状態 | コード | 内容 |
| --- | --- | --- |
| 400 | `INVALID_LOCALE` | `locale` がないか、言語コードとして読めません。 |

## キャッシュ

- CDN のキャッシュから配信します。キャッシュは最長1時間で、バナーを変えたときと、表示期間の切り替わりで入れ替わります。ブラウザのキャッシュは最長1分です。
- キャッシュに当たらない読み込みは、1つの IP アドレスから1分に300回までです。
- 取得に失敗したときは、前回の内容で表示を続ける作りをおすすめします。

## 画像・動画

- `mediaUrl` は、表示期間中だけ取得できます。期間の前後やバナーを削除したあとは、`HEAD` や `Range` のリクエストも含めて404を返します。
- 動画は `Range` リクエストに対応しています。
- URL を組み立てず、必ず応答の `mediaUrl` をそのまま使ってください。
