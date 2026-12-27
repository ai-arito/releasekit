# li1

印刷済みの QR を変えずに短縮リンクの行き先を編集する。

## Sub-features

- `link` 作成、編集、履歴からの復元、CSV 出力と削除。
- `qr` 選択したリンクの QR プレビュー。
- `schedule` 指定日時に転送先を変更する予約。
- `scope` サークル外のリンクの存在を隠す。

## How to get to it (user POV)

- サイドバーの「リンク」から /app/links を開く。行を選ぶと詳細が開く。
- /docs/links/embed-guide から埋め込みガイドを読む。

## Driving it with Playwright

Preconditions: `$filter='account integrated /app/links|links preserve ordering across pages|Links range selection|Links bulk validates|Links keeps the first 50|Link copies the edited destination|li1 hides other'`。links-ui.spec.ts は owner、security-audit.spec.ts は別のローカル環境で権限のない member を使う。

- **作成と QR**　button「リンクを作成」から dialog の `getByLabel('リンク先 URL', { exact: true })` に https://example.com/e2e-li1-target を入力し「作成」。編集時も完全一致でコピーボタンと区別する。詳細の `img.qr-code__image` で SVG の `blob:` URL を確認する。追加で「SVG」「PNG（1024px）」をダウンロードする。
- **編集**　radio「編集」で末尾を e2e-li1-updated に変更し「保存」。行の「元に戻す」と CSV の更新済み URL を照合する。
- **編集の追加確認**　「クエリを引き継ぐ」を設定して保存する。「履歴」の「このリンク先に戻す」でパラメータのない URL を復元し、詳細を開き直して URL を照合する。
- **一括操作**　ページをまたいで並び順を確認し、範囲選択後に「一時停止」「再開」「作品を変更」を試す。「削除」は確認後に実行する。モバイルで 50 件ずつの処理の 2 回目を失敗させ、先頭 50 件は変更が残り、失敗分だけ元に戻ることを確認する。
- **予約の追加確認**　削除前にデスクトップの `.link-inspector` で「切替予約」を押す。dialog「リンク先の切替を予約」の `input[name=destinationUrl]` に https://example.org/、`input[name=switchAt]` に日本時間の10分後を指定する。元に戻す場合は `input[name=revert]` をオンにし、`input[name=revertAt]` に切替後の時刻を入れる。「予約」後に「予約を確認」で URL と時刻を照合する。モバイルの編集ダイアログでは「切替を予約」「切替の予約を確認」を使う。
- **認可**　security-audit.spec.ts の li1 hides other で履歴取得、編集、予約の PUT と DELETE を含む各操作を比較する。他サークルと存在しない ID は同じ 404、LINK_NOT_FOUND、同じ本文。所属先の権限不足は 403 PERMISSION_DENIED。

## Gotchas

- apps/li1 の旧 SPA は廃止済み。管理画面へは 302 で Account に転送する。
- 公開リンクは一時停止中なら 503 `LINK_PAUSED`。切替と復帰はリクエスト時に判定し、エッジのキャッシュ期間は次の境界まで、最長 300 秒。切替時刻後の手動編集を優先する。転送と時刻境界は `apps/li1/tests/public-redirect.test.mjs`、リンク先の検証は `apps/li1/tests/destination.test.mjs` で補う。
- QR の表示は読み取り成功や外部転送の証明にならない。予約の保存と時刻到達後の切替も別に記録する。
- 予約の拒否テストでは正常系の予約は作られない。
