# ReleaseKit エラー監視（ティラノスクリプト／ティラノビルダー）

スクリプトエラーを作者の ReleaseKit に自動送信するプラグインです。ReleaseKit のエラー監視画面（「プラグイン」）からダウンロードすると、その作品の ID と送信専用トークンが `config.js` に自動設定された状態で手に入ります。

## 導入（ティラノスクリプト）

1. ReleaseKit のエラー監視画面から `clip_error.zip` をダウンロードして解凍し、`clip_error` フォルダを `data/others/plugin/` に置きます。
2. `data/scenario/first.ks` の冒頭に次の1行を追加します。

   ```text
   [plugin name="clip_error"]
   ```

`config.js` の編集は不要です。

## 導入（ティラノビルダー）

1. ReleaseKit のエラー監視画面から `clip_error.tbp` をダウンロードします。
2. ティラノビルダーのプラグイン管理から `clip_error.tbp` を読み込んで有効にします。

`config.js` の編集も `first.ks` への追記も不要です。

## 収集するデータ

- エラー名・メッセージ・スタックトレース（先頭16行）・`TYRANO.kag.error` 経由のシナリオエラー
- ティラノバージョン・シナリオファイル名・直前のラベル・実行中タグ名／行番号
- 直前の進行履歴（jump / call / return / label / bg / chara_show / chara_hide / iscript / eval / plugin、最大30件）
- ゲームバージョン・OS／ブラウザ情報・ランダムな端末 ID・発生回数
- ホームディレクトリのユーザー名と IP アドレスは送信前に自動で伏せます。テキスト本文・プレイヤー名・セーブデータは収集しません。
