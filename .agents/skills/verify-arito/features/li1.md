# li1

印刷済みの QR を変えずに短縮リンクの行き先を編集する。

## Sub-features

- `link` 作成、編集、CSV 出力と削除。
- `qr` 選択したリンクの QR プレビュー。
- `schedule` 指定日時に転送先を変更する予約。
- `scope` サークル外のリンクの存在を隠す。

## How to get to it (user POV)

- サイドバーの「リンク」から /app/links を開く。行を選ぶと詳細が開く。
- /docs/links/embed-guide から埋め込みガイドを読む。

## Driving it with Playwright

Preconditions: `$filter='account integrated /app/links|li1 hides other'`。links-ui.spec.ts は owner、security-audit.spec.ts は別のローカル環境で権限のない member を使う。

- **作成と QR**　button「リンクを作成」から dialog の `getByLabel(/リンク先 URL/)` に https://example.com/e2e-li1-target を入力し「作成」。詳細の `.qr-code__image svg` を確認する。
- **編集**　radio「編集」で末尾を e2e-li1-updated に変更し「保存」。行の「元に戻す」と CSV の更新済み URL を照合する。
- **予約の追加確認**　削除前に「切替を予約」を押す。dialog「リンク先の切替を予約」の `input[name=destinationUrl]` に https://example.org/、`input[name=switchAt]` に日本時間の10分後を指定する。「予約」後に「切替の予約を確認」を開き、URL と時刻を照合する。
- **認可**　security-audit.spec.ts の li1 hides other で履歴取得、編集、予約の PUT と DELETE を含む各操作を比較する。他サークルと存在しない ID は同じ 404、LINK_NOT_FOUND、同じ本文。所属先の権限不足は 403 PERMISSION_DENIED。

## Gotchas

- QR の表示は読み取り成功や外部転送の証明にならない。予約の保存と時刻到達後の切替も別に記録する。
- 予約の拒否テストでは正常系の予約は作られない。
