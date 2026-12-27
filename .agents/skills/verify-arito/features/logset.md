# Logset

作品の更新履歴を編集し、公開ページの URL と各言語の告知画像を確認する。

## Sub-features

- `entry` バージョンと更新内容を保存する。
- `public` 公開先の確認と URL のコピー。
- `translation` 翻訳を追加し、言語別の PNG を書き出す。

## How to get to it (user POV)

サイドバーの更新履歴から作品を選ぶ。/app/changelogs?circle=:circleId&work=:workId&from=account で同じ編集画面へ進める。作品ホームには更新履歴が最大 3 件並ぶ。コマンドパレットの「更新履歴を追加」から初回の編集画面を開ける。ガイドは /docs/changelogs/guide。

## Driving it with Playwright

Preconditions: `$filter='changelogs uses the desktop studio|palette opens the first changelog entry|作品ホームは初回の4ツールを対等に扱い|changelogs list shortcuts'`。changelogs-ui.spec.ts の更新履歴のない作品から開始する。

- **編集**　button「最初の更新履歴を追加」を押す。`#entry-version` に `1.0.0`、`#entry-content-ja` に「初期リリースを公開しました。」を入力する。`.chg-studio__foot button[type="submit"]` で保存後に「1.0.0を編集」が出る。
- **公開先**　button「公開 URL」で同名の dialog と .public-url-panel を確認する。追加で「公開ページ URL をコピー」の値と link「公開ページを開く」の href を照合する。JSON URL（開発者モードがオフなら「JSON URL」を展開）と li1 の固定リンクも確認する。外部サイトへ遷移しない。
- **翻訳**　「1.0.0を編集」「対応言語を追加」から「言語を追加」で checkbox「英語」を選び、「1件を追加」「保存」を順に押す。`#language-panel-en-tab` に切り替え、`#entry-content-en` で英訳を編集する。「告知画像」の combobox「言語」を切り替え、radio「ライト」「ダーク」と「PNG を保存」を確認する。「画像をコピー」の成功表示を確認する。追加で保存した PNG を開いて言語と本文を照合する。
- **一覧**　ux-polish.spec.ts の一覧で `j` / `k` で移動し、`Enter` で編集、`c` で新規作成、`/` で検索、`?` でヘルプを開く。検索入力中やダイアログ表示中に一覧が動かないことを確認する。
- **モバイル**　幅 390 px で `.page-head__actions .btn` の 4 ボタンが折り返しても文字が切れず、画面に横スクロールが出ないことを確認する。
- **表示の追加確認**　「項目設定」で表示項目を選ぶ。「絞り込み」で「未翻訳あり」を選び、翻訳のない項目と照合する。

## Gotchas

- 初回登録後は一覧の編集ボタンを使う。告知画像にはプレビューと一覧の両方に入口がある。
- `apps/logset` は廃止済み。公開ページ `/p/:publicId` と JSON `/o/:publicId.json` は `apps/banner`（`BannerWorker`）が配信する。公開範囲と予約時刻は `apps/banner/tests/logset-edge.test.mjs` で確認する。
