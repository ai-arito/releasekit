# エラー収集プラグインの E2E

恒常的なブラウザー spec・受信モック・導入 fixture をここに置きます。製品と Clip 本体から独立した検証境界のためです。使い捨ての実行スクリプト、実行結果、変更履歴は含めません。

## 隔離境界と故障要因

実装前に整理した、HTTP 受信モックとエンジン fixture で確認すべき故障要因です。

- 配置先、first.ks → plugin → init.ks → loadjs の順序、plugins.js の有効状態・パラメータ・ファイル名が違うと有効にならない。
- 実 MZ 資産の取得・ハッシュ照合・公式 Utils／Graphics との逐語一致に失敗する、PIXI → core → managers の順序や依存・Graphics の初期化が不足して実装を読み込めない。
- 実 PluginManager が無効項目を読み込む、パラメータを登録しない、非同期スクリプトの失敗・未完了を起動成功と扱う、プラグインがインストールされず printError がラップされない。
- 実 Graphics.printError から送信されない、MZ の実バージョン・初回改訂・回数が違う、元のエラー表示が消える、再発が60秒未満で送信される・別 ID になる・改訂が衝突する、実ページの ErrorEvent を捕捉しない。
- リソースエラーを収集する、元の表示やイベントを抑制する、任意の拒否オブジェクトからゲーム情報を収集する。
- 未知キー、metadata の型・項目数、改行・NUL、本文20,000文字、JSON 全体64KiBの違反で受理されない。
- メッセージ・スタック・タイトル・設定・場面・UA からホームパスのユーザー名や IPv4／IPv6 が漏れる。
- 同一シグネチャを別報告にする、異なる先頭フレームを合算する、再発回数を送れない。
- 送信中の再発を成功応答で消す、応答喪失後に内容が変わった報告を同じ改訂で送り409になる、成功した更新を再送回数に数える。
- 更新待ちの間に終了・オフライン化・429になると回数が消える、更新タイマーが再発のたびに延長され続ける。
- キュー上限20件を超える、古い項目以外を捨てる、送信中のあふれで別項目を削除する、再送順・報告 ID・端末 ID が変わる、キーを保存する。
- 通信・HTTP失敗や保存不可・破損で元のエラー処理を壊す、保存も送信も失敗したのに通知する。
- 429 の60秒未満の再送、長い数値／HTTP日付の Retry-After の無視、新しいエラーや再起動による待機の回避、セッション内3回を超える再送。
- 通知がフォーカス・ポインターを奪う、再発ごとに増える、消えない。
- モックが同一改訂の異なる内容を受理する、新改訂を別報告にする、古い改訂の再送で最新版・改訂台帳を変える、実 ingest と異なる応答を返す、不正ペイロードを受理する。

## 実行方法

前提は Node.js 24 以上、npm、Chromium の実行に必要な OS ライブラリです。リポジトリルートで実行します。既存の devDependencies（Playwright・esbuild）と zod を使い、ランナーやシェルスクリプトは追加しません。

```sh
npm ci
npx playwright install chromium
node --test tests/e2e/error-plugins/collector.test.mjs
```

Linux でブラウザーの OS ライブラリが不足する場合は、管理者が `npx playwright install-deps chromium` で用意してください。初回の fixture 準備には `raw.githubusercontent.com` と `developer.rpgmakerweb.com` への HTTPS 接続が必要です。

モックは spec が loopback の空きポートで起動・停止します。スキーマは実行のたびに `worker/redesign/ingest-keys.ts` の `line`・`METADATA_KEY`・`apiReportSchema` を読み、esbuild で TypeScript を変換して実行します。受信スキーマの複製や Clip 本体の変更はありません。配布 JS の固定送信先は Playwright のネットワーク境界でこのモックへ転送し、本番には送りません。

受信口・fixture 配信だけを単独で起動する場合は次のコマンドを使います（終了は Ctrl-C、送信先のネットワーク転送は spec が行います）。

```sh
node --input-type=module -e 'import { createFixtureMock } from "./tests/e2e/error-plugins/mock.mjs"; const mock = await createFixtureMock(undefined, 4318); console.log(mock.base);'
```

受信口は `http://127.0.0.1:4318/ingest/v1/e2e`、fixture は `/tyrano/index.html`、`/rpgmaker/index.html`、`/rpgmaker-real/index.html` です。キーは検証専用のダミー値 `clip_ik_e2e_only` です。モックは通常の受理に加えて、同一 ID・同一改訂・同一内容の重複、同一改訂の異なる内容への `409 SOURCE_REVISION_CONFLICT`、新改訂による同じ報告の更新をモデル化しています。実サーバーの DB・認証・案件化の検証ではありません。

HTTP 応答は実 ingest と同じく、新規・更新とも `acceptance: "stored"`、重複は `"duplicate"` です。証跡の `acceptance: "updated"` と `sourceRevision` は、モック側で更新と改訂台帳を確認するための記録です。

## 導入 fixture と出典

- `fixtures/rpgmaker/js/plugins.js` はエディタが保存する `$plugins` 配列形式です。ClipErrorCollector の `status: true` と3項目の文字列パラメータを持ちます。`plugin-manager.js` は有効状態・パラメータ登録・スクリプト読込の境界 fixture です。無効な項目は読み込まないことも確認します。実行時に配布元の単一 JS を `projects/rpgmaker/js/plugins/ClipErrorCollector.js` へコピーします。
- `fixtures/rpgmaker-real/` は実 MZ プロジェクトと同じ順序で `pixi.js` → `rmmz_core.js` → `rmmz_managers.js` → `js/plugins.js` → `bootstrap.js` を読み込みます。MZ 1.0.0 の実コア・実 PluginManager を含む managers・PIXI は [stak/rmmz-corescript の固定コミット](https://github.com/stak/rmmz-corescript/tree/bf0acba03d82bf92b1e8b848edbc19f330cff417)から取得します。実 `main.js` と同じ `PluginManager.setup($plugins)` で有効化し、非同期のインストール完了を待ちます。`js/plugins.js` は無効ダミー1件と、既存 MZ fixture と同じ3項目の文字列パラメータを持つ有効な ClipErrorCollector を含みます。配布元 JS は `projects/rpgmaker-real/js/plugins/ClipErrorCollector.js` へコピーします。実 `Graphics.printError` に TypeError を渡し、原実装による `#errorPrinter` の生成・表示も確認します。ゲーム本編は起動せず、`Graphics.initialize()` による描画初期化は行いません。
- `fixtures/tyrano/data/scenario/first.ks` の `[plugin name="clip_error"]` から、公式の plugin／loadjs を経由して読み込みます。設定 fixture と配布元の init.ks・JS を `projects/tyrano/data/others/plugin/clip_error/` に配置します。シナリオ呼び出し・タグ行の実行・マップ／シナリオ状態は境界 fixture です。
- エンジンソース自体はコミットしません。`fixtures/engine-assets.json` が取得先と期待する SHA-256 を固定します。ティラノの KAG・タグ・jQuery は [公式リポジトリの固定コミット](https://github.com/ShikemokuMK/tyranoscript/tree/4868f30bca2d9bfdfd8239d9d1471e0ce7381730)、MZ の Utils／Graphics は [公式公開 API ソース](https://developer.rpgmakerweb.com/rpg-maker-mz/Utils.js.html)です。MZ ソースは HTML から取り出した JS のハッシュを照合します。出力先に取得済みファイルがあれば再照合して使います。取得失敗やハッシュ不一致では検証を失敗させ、別実装への置き換えは行いません。
- ミラーの真正性は、固定ハッシュの照合に加え、`rmmz_core.js` のバイト列が公式 JSDoc 抽出の `utils.js`（7,287 bytes）と `graphics.js`（17,101 bytes）をそれぞれ連続部分列として含むことをアサートして担保します。取得時・キャッシュ再利用時とも検証し、一致しなければ失敗させます。

## 確認項目と証跡

47項目（ティラノ21、MZ 境界 fixture 22、実 MZ 4）です。Node の集計は親スイート1件を含む48件です。既存43項目を維持し、実 MZ 専用の4項目を追加しています。

- 既存27項目: 実スキーマ・送信内容、マスク、シグネチャ集約、未処理 Promise、オフライン集約・20件上限・保存順、送信中のあふれ、HTTP失敗と応答喪失、文字数／バイト数、429 の待機・再送上限、保存失敗と通知、HTTP負例、MZ の元表示。
- 更新12項目: 60秒の固定窓と5回の成功更新、送信中の再発、初回／更新の応答喪失後の再発、更新待ちで終了して次回起動、送信済み報告のオフライン更新、更新の429・回数増加・再送上限と再起動（各エンジン6項目）。
- 導入2項目: 上記プロジェクト形式での有効化・送信、再読み込み時の二重登録防止。
- モック2項目: ブラウザーから重複・409・新改訂更新・古い改訂の重複を送り、最新の発生回数が維持されること。
- 実 MZ 4項目: 実 PluginManager.setup による有効項目のみのロード・3パラメータ完全一致・ラップ完了、実 Graphics.printError からのスキーマ適合送信と元表示、60秒窓の同一 ID・改訂2・発生2回の更新（HTTP は stored、台帳は updated）、実ページの window ErrorEvent 捕捉。実 Utils のエンジン名 MZ・バージョン 1.0.0 も確認します。

既定の出力先は gitignore 済みの `test-results/error-plugins/` です。`CLIP_PLUGIN_E2E_OUTPUT` で変更できます。結果 JSON、全受信要求（実 MZ は HTTP 受理応答も含む）、読込パス一覧、使用した実スキーマ、オフラインキュー、更新待ちキュー、通知と実 MZ エラー表示のスクリーンショット、3 fixture の Playwright trace と実行時のプロジェクト構成を残します。これらはコミットしません。

```sh
npx playwright show-trace test-results/error-plugins/tyrano-trace.zip
npx playwright show-trace test-results/error-plugins/rpgmaker-trace.zip
npx playwright show-trace test-results/error-plugins/rpgmaker-real-trace.zip
```

実 MZ 1.0.0 のロード経路（実 PluginManager.setup）と実 Graphics.printError の捕捉・元表示・送信経路は検証済みです。実エディタ／ビルダーの GUI 操作、ビルダーへの `.tbp` 実インポート、エディタによるパラメータ入力・保存そのもの、実プロジェクトのゲーム本編の完全起動（マップ・データ読み込みを含む）、パッケージ版 NW.js、MV 実機は未検証です。
