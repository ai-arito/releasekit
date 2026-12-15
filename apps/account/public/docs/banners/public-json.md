# ReleaseKit バナー公開JSON仕様

作品に表示するバナーを、ゲームやWebサイトなどの利用側アプリから取得するための公開JSONです。認証は不要です。

## URL

```text
GET https://banner.releasekit.example.com/public/v1/works/{workId}/banners.json?locale={locale}
```

- `workId` はアカウント管理の作品 ID（UUID）です。管理画面で確認できます。
- `locale` は必須です。作品に設定した言語のBCP 47形式の言語コード（`ja`・`en`・`zh-Hant` など）を指定します。大文字・小文字は正規化されます（`EN-us` は `en-US` として扱います）。
- `locale` 以外のクエリは無視します。
- `GET`・`HEAD`・`OPTIONS` に対応します。

`locale` は作品に設定した言語と完全一致で照合します。作品の言語が `ja` のときに `ja-JP` を指定すると空の一覧になります。端末の言語（`ja-JP`・`en-US`・`zh-Hant-TW` など）をそのまま渡さず、作品に設定した言語のどれかに丸めてから指定してください（後述の「[端末の言語を作品の言語に丸める](#端末の言語を作品の言語に丸める)」）。

## 固定URL（リンク）

管理画面の公開 JSON の欄にある「固定 URL」の「発行」を押すと、公開JSONのURLへ転送する `https://links.releasekit.example.com/{code}` の固定URLを発行できます（ReleaseKit のリンクとして、作品のサークルに作られます）。

- 固定URLは作品×言語ごとに1つです。一度発行すると管理画面に表示し続け、もう一度押しても同じURLを返します（新しい固定URLは作りません）。
- アクセスすると、発行したときに選んでいた言語の公開JSONのURLへ `302` で転送します。`locale` は発行時の言語で固定です。言語ごとに別の固定URLを発行してください。固定URLにクエリを付けても、`locale` は変えられません。
- 転送先は ReleaseKit のリンク画面で後から差し替えられます。ゲームに埋め込んだURLを変えずに、取得先を別の作品などに向け直したいときに使います。
- 応答の中身は公開JSONそのものです。転送を1回はさむ以外、キャッシュ・エラーなどの扱いは公開JSONと同じです。
- 固定URLの転送にも `Access-Control-Allow-Origin: *` が付くため、ブラウザ（WebGL・Webサイト）の `fetch` でも転送を追って取得できます。`fetch` は転送を自動で追うので、`redirect` の指定は不要です（`redirect: "manual"` にすると本文を読めません）。
- 転送を1回はさむぶん、公開JSONのURLを直接使うより取得が少し遅くなります。転送先を差し替える予定がなければ、公開JSONのURLを直接使ってください。

## 応答

```json
{
  "banners": [
    {
      "mediaType": "image",
      "mediaUrl": "https://banner.releasekit.example.com/public/v2/media/0b7f.../ja?v=1790000000000",
      "destinationUrl": "https://example.com/sale"
    },
    {
      "mediaType": "video",
      "mediaUrl": "https://banner.releasekit.example.com/public/v2/media/5c1e.../ja?v=1790000000000",
      "destinationUrl": "https://example.com/new-title"
    }
  ]
}
```

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `banners` | object[] | いま表示してよいバナー。表示期間外のものと、管理画面で一時停止しているものは含みません。0件なら空配列です。 |
| `banners[].mediaType` | string | `image` か `video` です。 |
| `banners[].mediaUrl` | string | 画像・動画の公開URL（絶対URL）。`?v=` を含めてそのまま使ってください。 |
| `banners[].destinationUrl` | string | バナーを押したときの遷移先URL。`http:` か `https:` です（後述）。 |

未知のフィールドが将来追加されることがあります。利用側は知らないフィールドを無視してください。

次の場合は、エラーではなく `{"banners":[]}` を返します。

- `workId` がUUIDでない、または存在しない・無効になった作品
- bannerで言語が設定されていない作品
- `locale` が作品に設定した言語に含まれない
- 表示期間内で、一時停止していないバナーが無い

## 含まれるバナーと並び順

指定した作品の作品別バナーと、その作品が属するサークルのサークル共通バナーのうち、次を満たすものを返します。

- 表示開始日時が未設定か現在時刻以前で、表示終了日時が未設定か現在時刻より後
- 指定した `locale` の表示内容がある（基準言語に連動する言語は、基準言語の画像・動画と遷移先URLを返します）

並び順は、優先度（0〜9999）の小さい順です。優先度が同じ場合は作成日時の新しい順です。配信側で並び替え済みなので、利用側は配列の先頭から表示してください。何件表示するかは利用側で決めます。

## 画像・動画

`mediaUrl` は `https://banner.releasekit.example.com/public/v2/media/{bannerId}/{locale}?v={更新時刻}` の形です。バナーを更新すると `v` が変わります。

| 項目 | 内容 |
| --- | --- |
| 形式 | 画像はJPEG・PNG・WebP・GIF・AVIF、動画はMP4・WebM。`Content-Type` に実際の形式が入ります。 |
| 大きさ | 1ファイル5MiB以内 |
| 範囲指定 | `Range` に対応します（`206`、範囲外は `416`）。`If-Range` も使えます。動画のシーク再生にそのまま使えます。 |
| `ETag` | 付きます。 |
| CORS | `Access-Control-Allow-Origin: *`、`Cross-Origin-Resource-Policy: cross-origin`。WebGLのテクスチャや `<video>` にそのまま読み込めます。 |
| キャッシュ | 最大7日（`Cache-Control: public, max-age=…`、`?v=` 付与時は `immutable`）。表示終了日時までで打ち切ります。 |

表示開始前・表示終了後・一時停止中・バナー削除後、および作品が無効になった作品別バナーのメディアは `404` を返します。表示期間の終わったバナーを利用側で表示し続けないよう、前回取得したJSONを長く使い回す場合も、`404` になったものは表示から外してください。

## 遷移先URLの扱い

`destinationUrl` は、サークルでバナーを編集できる人が入力したURLです。保存時に次を確認しています。

- スキームは `http:` か `https:` だけ
- ユーザー名・パスワードを含まない
- ホスト名がある
- 2,048文字以内（正規化後）

それでも、利用側では次を守ってください。

- 開く直前にもスキームが `http:` か `https:` であることを確認し、それ以外は開かないでください。
- ゲーム内のWebViewで開く場合は、ゲームの認証情報やJavaScriptブリッジを渡さないでください。外部ブラウザ（Unityなら `Application.OpenURL`）で開くのが安全です。
- URLにプレイヤーIDやトークンなどを付け足さないでください。遷移先は第三者のサイトである場合があります。
- Webでは `<a href>` に `target="_blank"` を使う場合、`rel="noopener noreferrer"` を付けてください。
- ゲームの外へ移動することがプレイヤーに分かるようにしてください（子ども向けやストアの規約で求められる場合があります）。

## キャッシュ

公開JSONは、次のヘッダーで返します。

| ヘッダー | 値 |
| --- | --- |
| `Cache-Control` | `public, max-age=900, stale-while-revalidate=3600`（ブラウザ・端末でのキャッシュ。最大15分） |
| `Cloudflare-CDN-Cache-Control` | `public, max-age=14400`（Cloudflareのエッジでのキャッシュ。最大4時間） |

どちらも、次にバナーの表示が始まる・終わる時刻までで打ち切ります（最短1秒）。バナーの作成・更新・一時停止・再開・削除と作品の言語設定の変更では、エッジのキャッシュを消すため、次の取得から反映されます（端末側は最大15分遅れます）。作品の所属サークルの変更などaccount側の変更は、キャッシュの期限まで反映されません。

作品が見つからないなど空の一覧を返す場合は、どちらも最大60秒です。

公開JSONには `ETag` を付けません。`If-None-Match` による `304` は返らないため、取得のたびに本文を受け取ります。

## CORS

公開JSONと画像・動画のすべての応答に `Access-Control-Allow-Origin: *` を付けます。ブラウザから直接 `fetch` できます。Cookieや認証情報は不要です。`OPTIONS` には `204` を返します（`Access-Control-Allow-Methods: GET, HEAD, OPTIONS`、`Access-Control-Max-Age: 86400`）。

## エラー

エラー応答は次の形式です。`code` で判定してください。`message`・`requestId` は変わることがあります。

```json
{ "error": { "code": "RATE_LIMITED", "message": "しばらくしてからもう一度お試しください。", "requestId": "…" } }
```

| ステータス | `code` | 内容 |
| --- | --- | --- |
| 400 | `INVALID_LOCALE` | `locale` が無い、空、64文字以上、またはBCP 47形式でありません。 |
| 404 | `ROUTE_NOT_FOUND` | 公開JSONのURLの形が違います（`/public/` 以下の未定義のパス）。 |
| 429 | `RATE_LIMITED` | 接続元IPごとの取得回数の上限（キャッシュに当たらない取得で120回/分）を超えました。`Retry-After`（60秒）待ってから再取得してください。 |
| 429 | `NETWORK_REQUIRED` | 接続元IPを確認できませんでした。通常のインターネット経由の取得では起きません。 |
| 500 | `INTERNAL_ERROR` | 配信側の問題です。時間をおいて再取得してください。 |
| 503 | `ACCOUNT_UNAVAILABLE` など | 作品の確認先（アカウント管理）に接続できませんでした。時間をおいて再取得してください。 |

`400`・`429`・`500`・`503` は `Cache-Control: private, no-store` で返し、キャッシュされません。画像・動画のURLの `404` は本文が `Not Found` のテキストです（JSONではありません）。

取得回数の上限は、Cloudflareのエッジのキャッシュに当たらなかった取得だけを数えます。キャッシュに当たった取得は上限に数えません。

利用側は前回取得した内容を保持し、起動時の取得に失敗しても表示を続けられるようにしてください。

## 組み込み例

### Unity（C#）

```csharp
IEnumerator LoadBanners() {
  using var req = UnityWebRequest.Get(
    "https://banner.releasekit.example.com/public/v1/works/{作品ID}/banners.json?locale=ja");
  yield return req.SendWebRequest();
  if (req.result != UnityWebRequest.Result.Success) yield break; // 前回の表示を残す
  // 並び順と表示期間は反映済み。そのまま上から表示する
  var list = JsonUtility.FromJson<BannerList>(req.downloadHandler.text);
  foreach (var b in list.banners) Show(b.mediaType, b.mediaUrl, b.destinationUrl);
}

void Open(string destinationUrl) {
  var uri = new Uri(destinationUrl);
  if (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp) return;
  Application.OpenURL(uri.AbsoluteUri);
}

[Serializable] class BannerList { public Banner[] banners; }
[Serializable] class Banner { public string mediaType, mediaUrl, destinationUrl; }
```

画像は `UnityWebRequestTexture.GetTexture(mediaUrl)`、動画は `VideoPlayer.url = mediaUrl` で読み込めます。

### JavaScript

```js
async function loadBanners() {
  const res = await fetch(
    "https://banner.releasekit.example.com/public/v1/works/{作品ID}/banners.json?locale=ja"
  );
  if (!res.ok) return; // 前回の表示を残す
  const { banners } = await res.json();
  // 並び順と表示期間は反映済み。そのまま上から表示する
  for (const banner of banners) {
    show(banner.mediaType, banner.mediaUrl, banner.destinationUrl);
  }
}

function open(destinationUrl) {
  const url = new URL(destinationUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") return;
  window.open(url.href, "_blank", "noopener,noreferrer");
}
```

### 端末の言語を作品の言語に丸める

作品に設定した言語（例では `ja`・`en`・`zh-Hant`）を並べておき、端末の言語を「完全一致 → 末尾のサブタグを外して一致」の順で探します。見つからなければ、作品の基準言語などを使います。

```js
const WORK_LOCALES = ["ja", "en", "zh-Hant"]; // 作品に設定した言語
const FALLBACK_LOCALE = "ja";                  // 見つからないときに使う言語

function workLocale(deviceLocales = navigator.languages) {
  for (const device of deviceLocales) {
    // ja-JP → ja、zh-Hant-TW → zh-Hant → zh のように、末尾から外して探す
    const parts = device.split("-");
    while (parts.length > 0) {
      const candidate = parts.join("-").toLowerCase();
      const found = WORK_LOCALES.find((locale) => locale.toLowerCase() === candidate);
      if (found) return found;
      parts.pop();
    }
  }
  return FALLBACK_LOCALE;
}

const url = `https://banner.releasekit.example.com/public/v1/works/{作品ID}/banners.json?locale=${encodeURIComponent(workLocale())}`;
```

Unityでは、`Application.systemLanguage`（`SystemLanguage.Japanese` など）を作品の言語コードに対応づけてください。

```csharp
static string WorkLocale() => Application.systemLanguage switch {
  SystemLanguage.Japanese => "ja",
  SystemLanguage.ChineseTraditional => "zh-Hant",
  SystemLanguage.English => "en",
  _ => "ja", // 作品に無い言語は、基準言語などに寄せる
};
```

HTTPでJSONを読めれば、Unity・Godot・ツクールMZ・ティラノスクリプト・Webなど環境を選びません。
