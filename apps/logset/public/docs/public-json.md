# logset.arito 公開ページ・公開 JSON 仕様

更新履歴を公開すると、プレイヤーがそのままブラウザで読める HTML 公開ページ（`GET https://logset.releasekit.example.com/p/{publicId}`）と、ゲームや Web サイトからプログラムで読み込める公開 JSON（`GET https://logset.releasekit.example.com/o/{publicId}.json`）の両方が利用できます。どちらも認証は不要です。

## 1. そのままリンクを貼る（RPGツクール・ティラノ・BOOTH・ふりーむ・PLiCy 向け）

- プレイヤー向けの公開ページ URL は `https://logset.releasekit.example.com/p/{publicId}` です。管理画面上部からコピーして配布サイトやゲームの「URL を開く」リンクにそのまま貼れます。
- 固定リンク（`li1`）を新規発行すると、この公開ページへ転送されます。
- 下書き保存した更新履歴（`status: "draft"`）および公開日時が未来の予約公開エントリは、公開ページにも公開 JSON にも含まれません。

## 2. プログラムから JSON を読み込む（開発者向け）

### URL

```text
GET https://logset.releasekit.example.com/o/{publicId}.json
GET https://logset.releasekit.example.com/o/{publicId}.json?channel=stable&platform=ios
```

- `publicId` は16文字の英数字・`-`・`_` です。管理画面またはMCPの `logset_list_changelog_outputs` の `jsonUrl` で確認できます。
- `GET`・`HEAD`・`OPTIONS`（CORSのプリフライト）に対応します。
- 更新履歴出力を削除して作り直すと `publicId` は変わります。発行済みのli1リンクは自動では付け替わりません。

### 絞り込み（`channel`・`platform`）

動いているアプリ自身のチャンネルとプラットフォームを指定すると、そのアプリに関係する更新履歴だけを返します。

| クエリ | 値 | 含まれる更新履歴 |
| --- | --- | --- |
| `channel` | `stable`・`beta`・`alpha`・`test` のどれか1つ | `channel` が指定値の項目と、`channel` を省略した項目 |
| `platform` | 下の表の値のどれか1つ | `platforms` に指定値を含む項目と、`platforms` を省略した項目 |

- 両方指定すると、両方の条件を満たす項目だけを返します。キーの順番は結果に影響しません。
- 各キーは1回だけ、値は1つだけ指定できます。複数の値（`platform=ios&platform=android` や `platform=ios,android`）は指定できません。1つのアプリが同時に動くチャンネルとプラットフォームは1つのため、必要なら利用側で複数回取得してください。
- 省略した項目は「すべてのチャンネル・すべてのプラットフォーム向け」として扱い、絞り込んでも含まれます。ベータ版だけの告知を正式版に出したくない場合は、その項目に必ずチャンネル「ベータ」を設定してください。
- 作品でリリースチャンネルや対象プラットフォームを使っていない場合も指定できます。その場合はすべての項目が省略扱いのため、絞り込みなしと同じ結果になります。
- 次の場合は `422 UNSUPPORTED_QUERY` を返します: `channel`・`platform` 以外のキー、上の表にない値、空の値、同じキーの繰り返し。

## 応答

```json
{
  "primaryLocale": "ja",
  "locales": ["ja", "en"],
  "updateTypes": ["新機能", "不具合修正"],
  "optionalFields": ["title", "platforms", "channel"],
  "entries": [
    {
      "version": "1.2.0",
      "localizations": {
        "ja": { "title": "春のアップデート", "content": "新しいステージを追加しました。\n不具合を修正しました。" },
        "en": { "title": "Spring update", "content": "Added a new stage.\nFixed bugs." }
      },
      "updateType": "新機能",
      "platforms": ["windows", "nintendo-switch"],
      "channel": "stable",
      "publishedAt": "2026-09-25T03:00:00.000Z"
    },
    {
      "version": "1.1.1",
      "localizations": {
        "ja": { "title": null, "content": "起動時の不具合を修正しました。" }
      },
      "publishedAt": "2026-09-20T03:00:00.000Z"
    }
  ]
}
```

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `primaryLocale` | string | 基準言語（BCP 47）。すべての項目にこの言語の `localizations` があります。 |
| `locales` | string[] | 作品で使用する言語。作品の設定の順です。 |
| `updateTypes` | string[] | 作品で設定した更新種別。未使用なら空配列です。 |
| `optionalFields` | string[] | 有効な任意項目。`title`・`platforms`・`channel` のいずれかです。 |
| `entries` | object[] | 公開済みの更新履歴。並び順は下の「並び順」を参照してください。 |
| `entries[].version` | string | バージョン表記（最大100文字）。形式は自由で、並び順には使いません。 |
| `entries[].localizations` | object | 言語コードをキーにした本文。基準言語は必ず含み、それ以外は翻訳が入力された言語だけ含みます。キーは必ず `locales` のどれかです（更新履歴に使われている言語は作品の言語から外せないため、`locales` にない言語のキーは出ません）。 |
| `entries[].localizations[locale].title` | string \| null | `optionalFields` に `title` がある場合だけ含みます。その言語でタイトルが未入力なら `null` です。 |
| `entries[].localizations[locale].content` | string | 本文（最大20,000文字）。 |
| `entries[].updateType` | string | 設定されている場合だけ含みます。値は `updateTypes` のどれかです。 |
| `entries[].platforms` | string[] | 1件以上設定されている場合だけ含みます。 |
| `entries[].channel` | string | 設定されている場合だけ含みます。 |
| `entries[].publishedAt` | string | 公開日時（ISO 8601、UTC）。 |

未知のフィールドが将来追加されることがあります。利用側は知らないフィールドを無視してください。

### 管理画面の表示とJSONの値

リリースチャンネル（`channel`）:

| 管理画面の表示 | JSONの値 |
| --- | --- |
| 正式版 | `stable` |
| ベータ | `beta` |
| アルファ | `alpha` |
| テスト | `test` |
| なし（未選択） | キーなし |

対象プラットフォーム（`platforms`）:

| 管理画面の表示 | JSONの値 |
| --- | --- |
| Windows | `windows` |
| macOS | `macos` |
| Linux | `linux` |
| Web | `web` |
| iOS | `ios` |
| Android | `android` |
| PlayStation 5 | `playstation-5` |
| Xbox Series X\|S | `xbox-series` |
| Nintendo Switch | `nintendo-switch` |
| 未選択 | キーなし |

### 省略された項目の意味

値のない項目はキーごと省略します（`null` にはしません。例外は `title` で、タイトルを使う作品では未入力の言語が `null` になります）。

| 省略されたもの | 意味 |
| --- | --- |
| `platforms` | すべてのプラットフォームが対象です。 |
| `channel` | すべてのチャンネルが対象です。 |
| `updateType` | 更新種別の指定なし。種別のラベルを出さずに表示してください。 |
| `localizations` の言語キー | その言語は未翻訳です。下の「言語の選び方」でほかの言語を表示してください。 |
| `title` キー | 作品でタイトルを使っていません（`optionalFields` に `title` がない）。 |

## 並び順

- `entries` は `publishedAt` の新しい順です。`publishedAt` が同じ場合は、管理画面やAPIで先に登録した項目が後ろ（後から登録した項目が先）になります。それも同じ場合は内部IDの順で、取得するたびに並びが変わることはありません。
- `localizations` のキーは作品の言語の順（`locales` の順）です。JSONのオブジェクトのキー順に依存しない実装にする場合は、`locales` の順に取り出してください。
- `locales`・`platforms` は作品や項目で設定した順です。

## 言語の選び方

未翻訳の言語はキーが出ません。表示する言語は次の順で探してください。

1. 端末やアプリで選ばれた言語（例 `zh-Hant-TW`）。大文字小文字は区別せずに比べます。
2. 言語タグの末尾の部分を1つずつ外した親の言語（`zh-Hant-TW` → `zh-Hant` → `zh`）。
3. `primaryLocale`（必ず存在します）。

言語コードは BCP 47 の正規形（`Intl.getCanonicalLocales` と同じ形。例 `ja`・`en`・`zh-Hant`・`pt-BR`）で入ります。

## 本文の表示

`title` と `content` は編集者が入力した**信頼できないプレーンテキスト**です。HTMLやMarkdownとして解釈せず、必ずエスケープして表示してください。

- Webでは `textContent` やフレームワークの通常のテキスト出力を使い、`innerHTML`・`dangerouslySetInnerHTML`・`v-html` などに渡さないでください。
- Unity の TextMeshPro などリッチテキストを解釈する部品では、リッチテキストを無効にするか `<noparse>` で囲んでください。
- 改行は `\n` で入ります。管理画面と同じ見た目にする場合は `white-space: pre-wrap` を使ってください。
- URLらしい文字列を自動でリンクにする場合は、`https:` などの許可したスキームだけをリンクにしてください。

## 公開日時

`publishedAt` が現在時刻以前の更新履歴だけを返します。未来の公開日時で保存した更新履歴（管理画面では「公開予約」）は、その日時を過ぎてから最初の取得で含まれます。絞り込み付きのURLも同じです。

## キャッシュ

| ヘッダー | 値 |
| --- | --- |
| `Cache-Control` | `public, max-age=900, stale-while-revalidate=3600`（予約公開が近い場合はその時刻までの残り秒数） |
| `ETag` | 応答本文のハッシュ |

- ブラウザや標準 HTTP クライアントは `Cache-Control: public, max-age=900, stale-while-revalidate=3600` をそのまま利用してください。`cache: "no-store"` や毎起動の手動 `If-None-Match` 付与は不要です（ブラウザで独自ヘッダーを付けると CORS プリフライト `OPTIONS` が発生します）。
- 更新履歴の保存・削除時は 60 秒以内にエッジキャッシュが無効化され、予約公開の日時到来時は `max-age` の自動短縮により切り替わります。
- ネイティブアプリなど標準 HTTP キャッシュを持たない環境では、アプリ側で 15 分程度キャッシュしたうえで、期限切れ時の再取得に失敗したとき（オフライン、`429`、`5xx`、タイムアウト）は前回保存した内容を表示し続けてください。更新履歴が表示されないことより、少し古い内容が出るほうが利用者にとって自然です。

## CORS

ブラウザ（Unity WebGL を含む）から直接取得できます。Cookieや認証情報は不要です。

- すべての応答に `Access-Control-Allow-Origin: *` と `Access-Control-Expose-Headers: ETag, Retry-After` を付けます。
- 独自のリクエストヘッダーを付けずに通常の `GET` で取得すれば、CORS プリフライト（`OPTIONS`）は発生しません。`Cache-Control`・`X-Requested-With`・トレース用のヘッダーなどを付けるとプリフライトで失敗するため、この URL には独自ヘッダーを付けないでください。

## エラー

エラー応答は次の形式です。`code` で判定してください。`message` は含まれない場合があります。

```json
{ "error": { "code": "RATE_LIMITED" } }
```

| ステータス | `code` | 内容 |
| --- | --- | --- |
| 404 | `NOT_FOUND` | `publicId` の形式が違うか、更新履歴出力が存在しません。 |
| 413 | `CHANGELOG_LIMIT_REACHED` | 公開データが上限（1,000件・本文と見出しの合計10MiB）を超えています。 |
| 422 | `UNSUPPORTED_QUERY` | `channel`・`platform` 以外のクエリ、未知の値、空の値、同じキーの繰り返しがあります。 |
| 429 | `RATE_LIMITED` | 接続元IPごとの取得回数の上限（120回/分、絞り込みの条件によらず合計）を超えました。`Retry-After` 秒待ってから再取得してください。 |

`429` 応答はキャッシュされません（`Cache-Control: no-store`）。

## サンプル: TypeScript（ブラウザ・Node.js 18以降）

標準 HTTP キャッシュ（`max-age=900`）を利用し、失敗時フォールバック用の保存と言語選択をまとめた例です。独自ヘッダーを付けないため CORS プリフライト（`OPTIONS`）は発生しません。保存先はブラウザの `localStorage` です。Node.js では `storage` を別の保存先に置き換えてください。

```ts
type Localization = { title?: string | null; content: string };
type Entry = {
  version: string;
  localizations: Record<string, Localization>;
  updateType?: string;
  platforms?: string[];
  channel?: string;
  publishedAt: string;
};
type Changelog = { primaryLocale: string; locales: string[]; updateTypes: string[]; optionalFields: string[]; entries: Entry[] };

const storage = window.localStorage;

/** 公開JSONを取得する。標準 HTTP キャッシュを利用し、失敗したら前回保存した内容（なければ null）を返す。 */
async function loadChangelog(publicId: string, filter: { channel?: string; platform?: string } = {}): Promise<Changelog | null> {
  const url = new URL(`https://logset.releasekit.example.com/o/${publicId}.json`);
  if (filter.channel) url.searchParams.set("channel", filter.channel);
  if (filter.platform) url.searchParams.set("platform", filter.platform);
  const key = `logset:${url.pathname}${url.search}`;
  const saved = storage.getItem(key);
  const cached = saved ? (JSON.parse(saved) as Changelog) : null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return cached;
    const body = (await response.json()) as Changelog;
    storage.setItem(key, JSON.stringify(body));
    return body;
  } catch {
    return cached;
  }
}

/** 要求した言語 → 親の言語 → primaryLocale の順に、翻訳がある言語を選ぶ。 */
function pickLocalization(changelog: Changelog, entry: Entry, requested: string): Localization {
  const available = Object.keys(entry.localizations);
  const parts = requested.split("-");
  for (let length = parts.length; length > 0; length -= 1) {
    const candidate = parts.slice(0, length).join("-").toLowerCase();
    const match = available.find((locale) => locale.toLowerCase() === candidate);
    if (match) return entry.localizations[match]!;
  }
  return entry.localizations[changelog.primaryLocale]!;
}

// 使い方: iOS の正式版アプリで、端末の言語で表示する。
const changelog = await loadChangelog("AbCdEfGhIjKlMnOp", { channel: "stable", platform: "ios" });
if (changelog) {
  for (const entry of changelog.entries) {
    const text = pickLocalization(changelog, entry, navigator.language);
    const heading = document.createElement("h3");
    heading.textContent = text.title ? `${entry.version} ${text.title}` : entry.version;
    const body = document.createElement("p");
    body.style.whiteSpace = "pre-wrap";
    body.textContent = text.content;
    document.querySelector("#changelog")?.append(heading, body);
  }
}
```

絞り込みをサーバーではなく利用側で行う場合は、次の条件で `entries` を絞ってください（サーバーの絞り込みと同じ規則です）。

```ts
const visible = changelog.entries.filter((entry) =>
  (entry.channel === undefined || entry.channel === "stable")
  && (entry.platforms === undefined || entry.platforms.includes("ios")));
```

## サンプル: Unity（C#）

`localizations` は言語コードをキーにしたオブジェクトのため、`JsonUtility` では読めません。Unity 公式の Newtonsoft Json パッケージ（`com.unity.nuget.newtonsoft-json`）を追加してください。WebGL でも同じコードで動きます。

```csharp
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using Newtonsoft.Json;
using UnityEngine;
using UnityEngine.Networking;

[Serializable]
public class ChangelogLocalization
{
    public string title;
    public string content;
}

[Serializable]
public class ChangelogEntry
{
    public string version;
    public Dictionary<string, ChangelogLocalization> localizations;
    public string updateType;       // 省略時は null
    public List<string> platforms;  // 省略時は null（すべてのプラットフォーム向け）
    public string channel;          // 省略時は null（すべてのチャンネル向け）
    public string publishedAt;
}

[Serializable]
public class Changelog
{
    public string primaryLocale;
    public List<string> locales;
    public List<string> updateTypes;
    public List<string> optionalFields;
    public List<ChangelogEntry> entries;
}

public class ChangelogLoader : MonoBehaviour
{
    [SerializeField] string publicId = "AbCdEfGhIjKlMnOp";
    [SerializeField] string channel = "stable";  // 空文字なら絞り込まない
    [SerializeField] string platform = "ios";    // 空文字なら絞り込まない

    string Url
    {
        get
        {
            var query = new List<string>();
            if (!string.IsNullOrEmpty(channel)) query.Add("channel=" + channel);
            if (!string.IsNullOrEmpty(platform)) query.Add("platform=" + platform);
            var url = "https://logset.releasekit.example.com/o/" + publicId + ".json";
            return query.Count > 0 ? url + "?" + string.Join("&", query) : url;
        }
    }

    string CacheFile => Path.Combine(Application.persistentDataPath, "changelog-" + publicId + "-" + channel + "-" + platform + ".json");
    string EtagKey => "changelog-etag-" + publicId + "-" + channel + "-" + platform;

    /// 取得して onLoaded に渡す。変更がなければ・失敗したら前回保存した内容を渡す（初回の失敗なら null）。
    public IEnumerator Load(Action<Changelog> onLoaded)
    {
        var cachedJson = File.Exists(CacheFile) ? File.ReadAllText(CacheFile) : null;
        using var request = UnityWebRequest.Get(Url);
        request.timeout = 10;
        var etag = PlayerPrefs.GetString(EtagKey, "");
        if (cachedJson != null && etag != "") request.SetRequestHeader("If-None-Match", etag);
        yield return request.SendWebRequest();

        string json = cachedJson;
        if (request.result == UnityWebRequest.Result.Success && request.responseCode == 200)
        {
            json = request.downloadHandler.text;
            File.WriteAllText(CacheFile, json);
            PlayerPrefs.SetString(EtagKey, request.GetResponseHeader("ETag") ?? "");
            PlayerPrefs.Save();
        }
        // 304（変更なし）とエラーは保存済みの内容を使う。
        onLoaded(json == null ? null : JsonConvert.DeserializeObject<Changelog>(json));
    }

    /// 要求した言語 → 親の言語 → primaryLocale の順に選ぶ。
    public static ChangelogLocalization Pick(Changelog changelog, ChangelogEntry entry, string requested)
    {
        var parts = requested.Split('-');
        for (var length = parts.Length; length > 0; length--)
        {
            var candidate = string.Join("-", parts, 0, length);
            foreach (var pair in entry.localizations)
            {
                if (string.Equals(pair.Key, candidate, StringComparison.OrdinalIgnoreCase)) return pair.Value;
            }
        }
        return entry.localizations[changelog.primaryLocale];
    }

    IEnumerator Start()
    {
        yield return Load(changelog =>
        {
            if (changelog == null) return;  // 初回かつ取得失敗。更新履歴の表示を省く。
            foreach (var entry in changelog.entries)
            {
                var text = Pick(changelog, entry, "ja");  // 実際はゲーム内の言語設定を渡す
                Debug.Log(entry.version + " " + text.title + "\n" + text.content);
            }
        });
    }
}
```

`Application.systemLanguage` は言語タグではないため、ゲーム内で使う言語タグ（`ja`・`en`・`zh-Hant` など）に変換してから `Pick` に渡してください。TextMeshPro に表示する場合は本文を `<noparse>` と `</noparse>` で囲むか、リッチテキストを無効にしてください。

## 更新履歴をCIから自動で登録する

更新履歴の登録・編集は、account.arito の API または Remote MCP から行えます。リリースのパイプラインから登録する場合はサークル連携（サービス間API）を使います。

1. account.arito でサークルの「連携」を開き、logset の権限と対象の作品を選んで連携を作成します。表示された Client ID と Client secret を CI のシークレットに保存します。
2. `https://account.releasekit.example.com/integration/v1/token` に `grant_type=client_credentials` でアクセストークンを取得します。
3. `https://account.releasekit.example.com/integration/v1/tools/call` で `logset_list_changelog_outputs` を呼んで出力の `id`（`outputId`）を確かめ、`logset_create_changelog_entry` で登録します。`publishedAt` はミリ秒のUNIX時刻です。

```sh
curl https://account.releasekit.example.com/integration/v1/tools/call \
  --request POST \
  --header "Authorization: Bearer $ACCOUNT_ARITO_ACCESS_TOKEN" \
  --header 'Content-Type: application/json' \
  --data '{"name":"logset_create_changelog_entry","input":{"circleId":"<circle_id>","outputId":"<output_id>","version":"1.2.0","localizations":[{"locale":"ja","content":"新しいステージを追加しました。"}],"channel":"stable","platforms":["ios","android"],"publishedAt":1790000000000}}'
```

- `logset_create_changelog_entry` は同じバージョンでも毎回新しい項目を作ります。CIの再実行で二重に登録しないよう、登録前に `logset_list_changelog_entries` で同じ `version`・`channel` の項目がないか確かめ、あれば `logset_update_changelog_entry` で更新してください。
- **`logset_update_changelog_entry` は項目の全体を置き換えます。** 送らなかった言語の翻訳は削除され、省略した `updateType`・`platforms`・`channel` は「指定なし」に戻ります。管理画面で翻訳担当が足した言語や、人が付けたチャンネルを CI の再実行で消さないよう、既存の項目を取得して `localizations` などをマージしてから送ってください。

### 既存の項目にマージして更新する

CIの再実行で登録と更新を兼ねる手順です（疑似コード）。

```ts
// callTool(name, input) は tools/call に {"name": name, "input": input} を送り、ツールの結果を返す関数とします。
// next は CI が作った内容です（例: { version: "1.2.0", localizations: [{ locale: "ja", content: "…" }], channel: "stable", publishedAt: 1790000000000 }）。
async function upsertEntry(circleId: string, outputId: string, next: EntryInput) {
  // 1. 同じ version・channel の項目を探す。100件ずつ返るので hasMore が false になるまで読む。
  let existing: Entry | undefined;
  for (let offset = 0; ; offset += 100) {
    const page = await callTool("logset_list_changelog_entries", { circleId, outputId, offset });
    existing = page.entries.find((entry) => entry.version === next.version && entry.channel === (next.channel ?? null));
    if (existing || !page.hasMore) break;
  }
  if (!existing) return callTool("logset_create_changelog_entry", { circleId, outputId, ...next });

  // 2. 既存の内容に CI の内容を重ねる。CI が送らない言語・項目は既存の値を残す。
  const localizations = new Map(existing.localizations.map((item) => [item.locale, {
    locale: item.locale,
    ...(item.title ? { title: item.title } : {}),
    content: item.content,
  }]));
  for (const item of next.localizations) localizations.set(item.locale, { ...localizations.get(item.locale), ...item });
  const merged = {
    version: next.version,
    localizations: [...localizations.values()],
    updateType: next.updateType ?? existing.updateType ?? undefined,
    platforms: next.platforms ?? (existing.platforms.length > 0 ? existing.platforms : undefined),
    channel: next.channel ?? existing.channel ?? undefined,
    publishedAt: next.publishedAt ?? existing.publishedAt,
  };

  // 3. 全体を送る。一覧では未設定の値が null・空配列で返るが、入力には null を送れないため省略する
  //    （JSON.stringify は undefined のキーを書き出さない）。
  return callTool("logset_update_changelog_entry", { circleId, entryId: existing.id, ...merged });
}
```
- 入力の最新のスキーマは `https://account.releasekit.example.com/integration/v1/tools/list` で確認できます。
- 手順の詳細: [account.arito 連携の設定](https://account.releasekit.example.com/docs/integrations/setup.md)、[logset の MCP・API](https://logset.releasekit.example.com/docs/mcp/setup.md)
