# ReleaseKit を単一ドメインでセルフホストする

公開ホストの例は `releasekit.example.com` です。管理画面と API は `apps/account` が担当します。**設定例だけでは全機能の公開パスは切り替わりません。** 同じホストで複数の Worker を使うには、短縮リンクや配信先のパスが管理画面と重ならないようにルーティングを設定する必要があります。

## 1. 作業用のコピーを用意する

Node.js 22 以上と npm を使います。以下は POSIX シェルの例です。設定のコピーは既存ファイルを上書きするため、新しいローカルコピーで実行してください。

```sh
git clone https://github.com/ai-arito/releasekit.git
cd releasekit
npm ci
npm run build:shared
cd apps/account
cp wrangler.example.jsonc wrangler.jsonc
```

`wrangler.jsonc` の `routes` と `RP_ID` を自分のホスト名に変更します。`APP_ORIGIN`、`BANNER_PUBLIC_ORIGIN`、`LOGSET_PUBLIC_ORIGIN`、`LI1_PUBLIC_ORIGIN`、`LI1_SHORT_ORIGIN`、`CLIP_PUBLIC_ORIGIN` には同じ HTTPS オリジンを指定します。

## 2. ストレージを割り当てる

Cloudflare の管理画面で次のリソースを作成し、設定の `<YOUR_…>` を置き換えます。D1 と KV は ID、R2 はバケット名を指定します。レート制限の `namespace_id` にはそれぞれ異なる数値の文字列を設定します。

- **D1** は下表のとおりに 5 個作成します。各 `d1_databases` 要素に `migrations_dir` を明記してください。省略すると管理画面用の SQL が別のデータベースにも適用されます。
- **KV** は OAuth 用に `OAUTH_KV` を作成します。
- **R2** は `MEDIA`、`BANNER_MEDIA`、`CLIP_EVENTS`、`CLIP_SYMBOLS` に別々のバケットを割り当てます。例の `<YOUR_MEDIA_BUCKET_ID>` にも、`releasekit-media` のような実際のバケット名を入れます。プレースホルダーのままだとビルドに失敗します。

| D1 バインディング | データベース名 | migrations_dir |
| --- | --- | --- |
| `DB` | releasekit-account | `./migrations` |
| `LI1_DB` | releasekit-li1 | `../li1/migrations` |
| `BANNER_DB` | releasekit-banner | `../banner/migrations` |
| `LOGSET_DB` | releasekit-logset | `../logset/migrations` |
| `CLIP_DB` | releasekit-clip | `../clip/database/migrations` |

`CLIP_DB` には `"migrations_table": "clip_v2_migrations"` も指定します。

## 3. 公開情報とメールを設定する

`apps/account/.env.local` に次の公開値を設定してからビルドします。未指定の項目には配布元の既定値が使われます。`VITE_` で始まる値はブラウザーに配信されるため、秘密鍵やパスワードを含めないでください。

```dotenv
VITE_LEGAL_OPERATOR=Example Studio
VITE_LEGAL_CONTACT=support@example.com
VITE_STATUS_PAGE_URL=https://status.example.com
```

### 登録メールの送信

1. Cloudflare で送信元アドレスを確認します。`EMAIL_FROM` と `send_email[0].allowed_sender_addresses` に同じアドレスを指定します。
2. Cloudflare Queues に送信用の `releasekit-registration-email` と、送信に失敗したメールを保管する `releasekit-registration-email-dlq` を作成します。
3. キュー名を変更した場合は `wrangler.jsonc` の `queues` も更新します。`worker/core/registration-email-queue.ts` の `registrationEmailDeadLetterQueueName` は失敗時のキュー名に合わせます。

受信用の Email Routing と、エラーのスタックを読み解く Clip Symbolicator コンテナは任意です。

## 4. ローカルで初期化して起動する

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

## 5. 公開前の確認

- [ ] 各アプリの Worker 設定を自分の環境に合わせ、共用するデータベースとバケットを同じものに揃えます。
- [ ] `services` の `LI1_PUBLIC`、`BANNER_PUBLIC`、`CLIP_INGEST` の接続先と各 Worker の名前・エントリーポイントを照合してください。
- [ ] 公開用 D1 には `--local` を `--remote` に変更し、対象を確認してから同じ順序でマイグレーションを適用します。
- [ ] 管理画面へのログイン、短縮リンクの転送、画像配信、更新履歴の取得、エラー受信を自分のホストで確認してください。

[README に戻る](../README.md)

