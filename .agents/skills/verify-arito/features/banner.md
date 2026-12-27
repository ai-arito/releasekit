# Banner

作品別にゲーム内の告知画像、リンク先、表示言語、期間を設定する。

## Sub-features

- `creative` 画像・動画（MP4/WebM）の登録、プレビュー、一時停止と削除。
- `locale` 対応言語と画像の共有設定。
- `period` 表示開始と終了の予約。

## How to get to it (user POV)

サイドバーから /app/banners に進む。「サークル共通」から「作品」へ切り替え、対象作品を選ぶ。コマンドパレットの「バナーを作成」や作品ホームの「バナーを作る」からも追加できる。

## Driving it with Playwright

Preconditions: `$filter='account integrated /app/banners|work language fence restores Banner|banner pages keep|palette quick creation opens once'`。banners-ui.spec.ts の owner と小さな PNG を使う。

- **配信設定**　radio「作品」、button「バナーを追加」の順に押す。dialog で「管理名」と「リンク先 URL」を入力し、`upload.setInputFiles(image)` で画像を指定する。「追加」後のカードとプレビュー、ローカル R2 へのアップロード応答を照合する。「一時停止」で応答 200 と表示の変化を確認する。
- **翻訳**　「対応言語を設定」から dialog「対応言語」を開く。「言語を追加」で checkbox「英語」を選び「1件を追加」「保存」。表示言語と未翻訳表示を確認し、カードの「編集」で button「言語を追加」を押す。switch「日本語と同じ」を切り替える。
- **予約の追加確認**　編集時に「表示期間」の #banner-starts-at と #banner-ends-at に未来の開始とそれより後の終了を設定する。「保存」後に「絞り込み」を開く。`#banner-state-filter` で `scheduled`（予約）を選んで「表示」を押す。対象を開き直して時刻を比較する。終了を開始より前にすると「表示終了日時は開始日時より後にしてください。」が出る。
- **編集と削除**　デスクトップの 2 ペイン表示でカードと `.banner-inspector` の選択を照合する。編集で「元に戻す」「やり直す」（Undo/Redo）を試す。追加で動画をプレビューする。削除時は「確認のため管理名を入力」に管理名を入れて確定する。
- **作品言語**　banners-ui.spec.ts の作品言語フェンス（I2）で、Account の更新失敗時に配信言語が元に戻り、再試行で対象言語に絞られることを確認する。
- **配信の追加確認**　作品の「配信 URL」とサークルの「配信状況」で対象作品を照合する。

## Gotchas

- apps/banner の旧 SPA は廃止済み。管理は Account、公開配信の作品・言語制限は `apps/banner/tests/logset-edge.test.mjs` で確認する。
- 対応言語が一つのとき「表示言語」は出ない。表示期間には画面のタイムゾーンを使う。
- 予約カードだけではゲーム内の実配信や期限後の自動終了は未確認。
