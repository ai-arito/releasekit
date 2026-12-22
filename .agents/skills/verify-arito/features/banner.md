# Banner

作品別にゲーム内の告知画像、リンク先、表示言語、期間を設定する。

## Sub-features

- `creative` 画像の登録、プレビュー、一時停止と削除。
- `locale` 対応言語と画像の共有設定。
- `period` 表示開始と終了の予約。

## How to get to it (user POV)

サイドバーから /app/banners に進む。「サークル共通」から「作品」へ切り替え、対象作品を選ぶ。既存のカードからも編集できる。

## Driving it with Playwright

Preconditions: `$filter='account integrated /app/banners|banner pages keep'`。banners-ui.spec.ts の owner と小さな PNG を使う。

- **配信設定**　radio「作品」、button「バナーを追加」の順に押す。dialog で「管理名」と「リンク先 URL」を入力し、`upload.setInputFiles(image)` で画像を指定する。「追加」後のカードとプレビュー、ローカル R2 へのアップロード応答を照合する。「一時停止」で応答 200 と表示の変化を確認する。
- **翻訳**　「対応言語を設定」から dialog「対応言語」を開く。「言語を追加」で checkbox「英語」を選び「1件を追加」「保存」。表示言語と未翻訳表示を確認し、カードの「編集」で switch「日本語と同じ」を切り替える。
- **予約の追加確認**　編集時に「表示期間」の #banner-starts-at と #banner-ends-at に未来の開始とそれより後の終了を設定する。「保存」後に「予約」で絞り込み、再度開いて時刻を比較する。終了を開始より前にすると「表示終了日時は開始日時より後にしてください。」が出る。

## Gotchas

- 対応言語が一つのとき「表示言語」は出ない。表示期間には画面のタイムゾーンを使う。
- 予約カードだけではゲーム内の実配信や期限後の自動終了は未確認。
