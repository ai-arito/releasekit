# Clip

作品ごとのエラーとフィードバックを開き、選択した報告だけを処理する。

## Sub-features

- `issues` エラー詳細、選択範囲のコピー、状態の一括変更。
- `feedback` 連絡先のコピー、解決、次の報告への移動。
- `access` 別作品、別サークル、閲覧専用メンバーの境界。

## How to get to it (user POV)

/app/clip で作品を開く。/app/clip/projects/:workId/issues のエラー一覧から詳細へ進む。サイドバーで /app/clip/projects/:workId/feedback に切り替える。

## Driving it with Playwright

Preconditions: `$filter='account integrated /app/clip|Clip bulk triage|Clip feedback triage'`。clip-ui.spec.ts の各テストが必要な報告を作る。

- **エラー**　list「エラー一覧」の checkbox を選択する。group「一括操作」の件数と「AI コピー」の対象を照合する。「エラー詳細ペイン」と group「ステータス」で解決済みと未選択の状態を確認する。失敗時は表示が元に戻ることを確認する。
- **報告**　先頭行の .clip-triage-toggle を押す。URL の feedback と .clip-triage-pane を照合する。「連絡先をコピー」で tester@example.com、「解決済みにする」で次の ID に進む。「閉じる」で一覧に戻る。
- **一括処理と認可**　POST /api/v1/clip/projects/:workId/feedback/bulk に別作品と別サークルの ID を混ぜる。updatedIds と deletedIds に対象内の ID だけが一度ずつ入り、対象外の feedback_reports が変わらないことを確認する。閲覧専用に変更すると「すべて選択」が消え、更新と削除は 403、状態は ignored のまま。

## Gotchas

- 混在 ID は対象外を結果から除く。空の選択は 422。[li1](li1.md) の 404 と取り違えない。
- ローカルのテストデータは SDK からの実送信を証明しない。クリップボードには検証用の連絡先が入る。
