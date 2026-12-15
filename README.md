# ReleaseKit

[Repository](https://github.com/ai-arito/releasekit) · [Homepage](https://github.com/ai-arito/releasekit#readme) · [Issues](https://github.com/ai-arito/releasekit/issues)

ReleaseKit はゲームの公開後に必要なリンク、バナー、更新履歴、エラー監視を一つの管理画面にまとめます。作品ごとに告知を配信し、プレイヤーが遭遇した問題を追跡できます。

ReleaseKit is a self-hostable toolkit for game teams. Manage links, rotate banners, publish multilingual changelogs and investigate errors from one dashboard on Cloudflare Workers.

| 機能 | できること | アプリ |
| --- | --- | --- |
| リンク | 短縮 URL の転送先を変更し、配信を一時停止する | `apps/li1` |
| バナー | 作品や言語に合わせて画像を配信する | `apps/banner` |
| 更新履歴 | リリースごとの変更点を複数言語で公開する | `apps/logset` |
| エラー監視 | ゲームから届いたエラーをまとめて調査する | `apps/clip` |

## 単一ドメインでセルフホストする

公開ホストの例は `releasekit.example.com` です。管理画面と API は `apps/account` が担当します。**設定例だけでは全機能の公開パスは切り替わりません。** 同じホストで複数の Worker を使うには、短縮リンクや配信先のパスが管理画面と重ならないようにルーティングを設定する必要があります。

### 1. 専用の作業コピーを用意する

Node.js 22 以上と npm を使います。以下は POSIX シェルの例です。設定のコピーは既存ファイルを上書きするため、新しいローカルコピーで実行してください。

```sh
npm ci
npm run build:shared
cd apps/account
cp wrangler.example.jsonc wrangler.jsonc
```

`wrangler.jsonc` の `routes` と `RP_ID` を自分のホスト名に変更します。`APP_ORIGIN`、`BANNER_PUBLIC_ORIGIN`、`LOGSET_PUBLIC_ORIGIN`、`LI1_PUBLIC_ORIGIN`、`LI1_SHORT_ORIGIN`、`CLIP_PUBLIC_ORIGIN` には同じ HTTPS オリジンを指定します。

### 2. ストレージを割り当てる

Cloudflare の管理画面で次のリソースを作成し、設定の `<YOUR_…>` を置き換えます。D1 と KV は ID、R2 はバケット名を指定します。レート制限の `namespace_id` にはそれぞれ異なる数値の文字列を設定します。

- **D1** は下表のとおりに 5 個作成します。各 `d1_databases` 要素に `migrations_dir` を明記してください。省略すると管理画面用の SQL が別のデータベースにも適用されます。
- **KV** は OAuth 用に `OAUTH_KV` を作成します。
- **R2** は `MEDIA`、`BANNER_MEDIA`、`CLIP_EVENTS`、`CLIP_SYMBOLS` に別々のバケットを割り当てます。

| D1 バインディング | データベース名 | migrations_dir |
| --- | --- | --- |
| `DB` | releasekit-account | `./migrations` |
| `LI1_DB` | releasekit-li1 | `../li1/migrations` |
| `BANNER_DB` | releasekit-banner | `../banner/migrations` |
| `LOGSET_DB` | releasekit-logset | `../logset/migrations` |
| `CLIP_DB` | releasekit-clip | `../clip/database/migrations` |

`CLIP_DB` には `"migrations_table": "clip_v2_migrations"` も指定します。

### 3. 公開情報とメールを設定する

`apps/account/.env.local` に次の公開値を設定してからビルドします。未指定の項目には配布元の既定値が使われます。`VITE_` で始まる値はブラウザーに配信されるため、秘密鍵やパスワードを含めないでください。

```dotenv
VITE_LEGAL_OPERATOR=Example Studio
VITE_LEGAL_CONTACT=support@example.com
VITE_STATUS_PAGE_URL=https://status.example.com
```

登録メールの送信には確認済みの送信元を `EMAIL_FROM` と `send_email` に指定します。Queues に `releasekit-registration-email` と `releasekit-registration-email-dlq` を作成し、`worker/core/registration-email-queue.ts` の `registrationEmailDeadLetterQueueName` を後者と一致させます。受信用の Email Routing と、エラーのスタックを読み解く Clip Symbolicator コンテナは任意です。

### 4. ローカルで初期化して起動する

`apps/account` で実行します。下記のマイグレーションはローカル環境だけに適用されます。

```sh
npx wrangler d1 migrations apply DB --local
npx wrangler d1 migrations apply LI1_DB --local
npx wrangler d1 migrations apply BANNER_DB --local
npx wrangler d1 migrations apply LOGSET_DB --local
npx wrangler d1 migrations apply CLIP_DB --local
npm run build
npm run dev
```

開発サーバーが表示する URL を開きます。ローカルで認証を試す場合は `.dev.vars` の `APP_ORIGIN` を開発サーバーに合わせてください。

### 5. 公開前の確認

各アプリの Worker 設定を自分の環境に合わせ、共用するデータベースとバケットを同じものに揃えます。`services` の `LI1_PUBLIC`、`BANNER_PUBLIC`、`CLIP_INGEST` の接続先と各 Worker の名前・エントリーポイントを照合してください。公開用 D1 には対象を確認してから同じ順序でマイグレーションを適用します。管理画面へのログイン、短縮リンクの転送、画像配信、更新履歴の取得、エラー受信を自分のホストで確認してください。

## 開発とライセンス

[開発とテスト](CONTRIBUTING.md) · [脆弱性の非公開報告](SECURITY.md) · [MIT License](LICENSE)
