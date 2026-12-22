# Logset

作品の更新履歴を編集し、公開ページの URL と各言語の告知画像を確認する。

## Sub-features

- `entry` バージョンと更新内容を保存する。
- `public` 公開先の確認と URL のコピー。
- `translation` 翻訳を追加し、言語別の PNG を書き出す。

## How to get to it (user POV)

サイドバーの更新履歴から作品を選ぶ。/app/changelogs?circle=:circleId&work=:workId&from=account で同じ編集画面へ進める。読者の公開先は /p/:publicId。

## Driving it with Playwright

Preconditions: `$filter='changelogs uses the desktop studio'`。changelogs-ui.spec.ts の更新履歴のない作品から開始する。

- **編集**　button「最初の更新履歴を追加」を押す。#entry-version と #entry-content-ja を確認し、「初期リリースを公開しました。」を入力する。`.chg-studio__foot button[type="submit"]` で保存後に「1.0.0を編集」が出る。
- **公開先**　button「公開 URL」で同名の dialog と .public-url-panel を確認する。追加で「公開ページ URL をコピー」の値と link「公開ページを開く」の href を照合する。外部サイトへ遷移しない。
- **翻訳**　「1.0.0を編集」「対応言語を追加」から「言語を追加」で checkbox「英語」を選び保存する。#entry-content-en で英訳を編集する。「告知画像」の combobox「言語」を切り替え、radio「ライト」「ダーク」と「PNG を保存」を確認する。ダウンロードした PNG を開いて言語と本文を照合する。

## Gotchas

- 初回登録後は一覧の編集ボタンを使う。告知画像にはプレビューと一覧の両方に入口がある。
- Account のローカル環境は Logset の公開ホストを提供しない。公開ページ本体の描画は別の隔離 Logset が必要。URL 表示だけで公開成功にしない。
