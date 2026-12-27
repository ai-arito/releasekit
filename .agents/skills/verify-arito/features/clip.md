# Clip

作品ごとのエラーとフィードバックを開き、選択した報告だけを処理する。

## Sub-features

- `issues` エラー詳細、選択範囲のコピー、状態の一括変更、統合と再発、リリース比較。
- `feedback` 連絡先のコピー、解決、次の報告への移動。
- `access` 別作品、別サークル、閲覧専用メンバーの境界。

## How to get to it (user POV)

/app/clip で作品を開く。/app/clip/projects/:workId/issues のエラー一覧から詳細へ進む。サイドバーで /app/clip/projects/:workId/feedback に切り替える。

## Driving it with Playwright

Preconditions: `$filter='account integrated /app/clip|Clip keeps long work|Clip bulk triage|Clip feedback triage|Clip merge|Clip compares releases'`。clip-ui.spec.ts と clip-release-and-inspector.spec.ts が必要なデータを用意する。

- **作品と設定**　/app/clip?view=all で長い作品名とサークル名が省略され、幅 1440 / 390 px でカードの矢印に重ならないことを確認する。/app/clip/projects/:workId/setup の「開発者向け設定」で「DSN をコピー」を確認する。RPG ツクール用プラグインの取得 API が 200 を返し、本文に作品 ID が含まれることを確認する。
- **エラー**　list「エラー一覧」の checkbox を選択する。group「一括操作」の件数と「AI コピー」の対象を照合する。「エラー詳細ペイン」と group「ステータス」で解決済みと未選択の状態を確認する。失敗時は表示が元に戻ることを確認する。
- **統合**　複数選択して「統合」を押し、dialog「エラーを統合」で統合先を確認して確定する。詳細からは「別のエラーへ統合」で対象の ID または URL を入力する。統合元と同じエラーを再送し、統合先の発生回数が増えることを確認する。
- **リリース比較**　「バージョン比較（N件）」を開く。「環境」を全体、staging、production と切り替え、24 時間の合計が 17 件、5 件、12 件になることを確認する。比較行で v1.0 を選び、URL の `?ver=1.0` と一覧を照合する。
- **報告**　先頭行の .clip-triage-toggle を押す。URL の feedback と .clip-triage-pane を照合する。「連絡先をコピー」で tester@example.com、「解決済みにする」で次の ID に進む。「閉じる」で一覧に戻る。
- **一括処理と認可**　POST /api/v1/clip/projects/:workId/feedback/bulk に別作品と別サークルの ID を混ぜる。updatedIds と deletedIds に対象内の ID だけが一度ずつ入り、対象外の feedback_reports が変わらないことを確認する。閲覧専用に変更すると「すべて選択」が消え、更新と削除は 403、状態は ignored のまま。

## Gotchas

- `issues/bulk` と `feedback/bulk` は混在する対象外 ID を除外し、空選択は 422。`POST /api/v1/clip/projects/:workId/issues/merge` は範囲外・不明 ID が一つでもあれば 404 で全件をロールバックする。自分自身だけへの統合は 422。
- 閲覧専用（`clip.view` のみ）ではフィードバックの「すべて選択」は消える。エラーでは「すべて選択」と「AI コピー」が残り、「統合」と状態変更は表示されない。
- Account の `CLIP_INGEST` はスタブで、SDK の実送信は未確認。生データの権限、シンボル更新の競合、プラグイン生成は `apps/clip/tests/` の `clip-raw-scope.test.mjs`、`clip-symbol-races.test.mjs`、`plugin-builder.test.mjs` で補う。クリップボードには検証用の連絡先が入る。
