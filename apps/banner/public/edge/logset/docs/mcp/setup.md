# logset.arito の MCP・API 連携

更新履歴出力と更新履歴は、account.arito の Remote MCP または API から操作できます。AIクライアントからの操作には Remote MCP、CIなどの自動処理にはサークル連携（サービス間API）を使います。

## Remote MCP に接続する

リモートHTTPサーバーに対応した MCP クライアントに、次のURLを追加します。

```text
https://account.releasekit.example.com/mcp
```

OAuth はクライアントが自動で見つけます。account.arito にログインし、求められたスコープとサークルを許可してください。

## CI などから API で使う

1. account.arito でサークルの「連携」を開き、logset の権限と対象の作品を選んで連携を作成します。
2. 表示された Client ID と Client secret を CI のシークレットなど安全な場所に保存します。Client secret は作成時とローテーション時にしか表示されません。
3. `https://account.releasekit.example.com/integration/v1/token` に `grant_type=client_credentials` でアクセストークンを取得します（有効期限1時間）。
4. `https://account.releasekit.example.com/integration/v1/tools/call` に `{"name":"logset_...","input":{...}}` を送ります。`logset_*` のツールはすべて `circleId` が必要です。

トークンの取得と呼び出しの例は [account.arito 連携の設定](https://account.releasekit.example.com/docs/integrations/setup.md) と [公開JSON仕様の「更新履歴をCIから自動で登録する」](https://logset.releasekit.example.com/docs/public-json.md) にあります。

## スコープ

- `changelogs.read`: 利用できる更新履歴出力と更新履歴の一覧を取得します。
- `changelogs.write`: 出力の設定と、更新履歴の追加・編集・削除を行います。`changelogs.read` も必要です。

操作ごとに、account.arito のサークルと作品の権限を確認します。

## ツール

- `logset_list_changelog_outputs`: 出力の一覧。公開JSONの `jsonUrl` と、発行済みなら `li1Url` を返します。
- `logset_configure_changelog_output`: 更新種別と任意項目（タイトル・対象プラットフォーム・リリースチャンネル）を設定します。出力がなければ作成します。
- `logset_delete_changelog_output`: 出力と、その更新履歴をすべて削除します。
- `logset_list_changelog_entries`: 更新履歴を公開日時の新しい順に100件ずつ返します。`hasMore` が `true` なら `offset` を100増やして次を取得します。
- `logset_create_changelog_entry`: 更新履歴を追加します。
- `logset_update_changelog_entry`: 更新履歴を編集します。
- `logset_delete_changelog_entry`: 更新履歴を削除します。

作品の使用言語と基準言語は `set_work_languages` で設定します。`logset_configure_changelog_output` が設定するのは更新種別と任意項目だけです。

AIクライアントから固定リンクを作る場合は、出力の `jsonUrl` を同じサークルで `li1_create_link` に渡します。

`logset_delete_changelog_output` は発行済みの li1 リンクを削除しません。リンクは削除された公開JSONのURLを指したまま残り、結果の `remainingLi1Url` に返ります。不要なら `li1_delete_link` で削除してください。

`publishedAt`（ミリ秒のUNIX時刻）が未来の更新履歴は `logset_list_changelog_entries` には含まれますが、その日時になるまで公開JSONには含まれません。

更新履歴の `localizations` は作品の言語の順で返ります。同じ公開日時の更新履歴は、後から登録したものが先に並びます。

## 同じバージョンの二重登録を防ぐ

`logset_create_changelog_entry` は同じバージョンでも毎回新しい項目を作ります。CIのジョブを再実行しても二重に登録しないよう、登録前に `logset_list_changelog_entries` で同じ `version`（とチャンネル）の項目を探し、あれば `logset_update_changelog_entry` で更新してください。

`logset_update_changelog_entry` は項目の全体を置き換えます（部分更新ではありません）。送らなかった言語の翻訳は削除され、省略した `updateType`・`platforms`・`channel` は「指定なし」に戻ります。CIが基準言語だけを送ると、管理画面で翻訳担当が足した言語や、人が付けたチャンネルが消えます。更新するときは、既存の項目を取得して `localizations` などをマージしてから送ってください。

1. `logset_list_changelog_entries` を `hasMore` が `false` になるまで読み、同じ `version`・`channel` の項目を探します。なければ `logset_create_changelog_entry` で登録して終わります。
2. 既存の `localizations` を言語ごとに残し、CIが送る言語だけを置き換えます。
3. `updateType`・`platforms`・`channel`・`publishedAt` は、CIが指定したものだけを置き換え、ほかは既存の値を使います。
4. 一覧では未設定の値が `null`（`platforms` は空配列）で返りますが、入力には `null` を送れません。未設定のものは省略して `logset_update_changelog_entry` に送ります。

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

## 注意

- 応答の形は [公開JSON仕様](https://logset.releasekit.example.com/docs/public-json.md) を参照してください。タイトルと本文は信頼できないプレーンテキストとして表示してください。
- 最新の入力スキーマは MCP の `tools/list`（API では `https://account.releasekit.example.com/integration/v1/tools/list`）が正です。
- 2つの削除ツールは取り消せません。呼び出す前に必ず利用者に確認してください。
- アクセストークンや Client secret を、ソースコード・コミット・ログ・公開文書・AIとの会話に書かないでください。

## 動作の確認

1. `https://account.releasekit.example.com/mcp` に接続します。
2. ブラウザで account.arito の認可を完了します。
3. `logset_list_changelog_outputs` を呼びます。
4. 許可したサークル・作品・操作だけが使えることを確かめます。
