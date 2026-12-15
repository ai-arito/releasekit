# ReleaseKit への貢献

## ローカル環境

Node.js 22 以上と npm を使います。クローン直後のリポジトリのルートで実行してください。セルフホスト用の設定を編集する場合は、テスト用の作業ツリーを分けてください。E2E は既定のデータベース名を参照します。

```sh
npm ci
npm run build:shared
npx playwright install chromium
```

## 変更と検証

変更は一つの目的に絞り、既存の型と共通 UI を使ってください。挙動を変える場合は、利用者の操作と期待結果を再現するテストを用意してください。共有パッケージを変更したら、パッケージと依存先のバージョンを合わせ、`npm install --package-lock-only` と `npm run shared:update` でロックファイルとマニフェストを更新します。

```sh
npm run shared:check
npm run typecheck:all
npm run build:all
cd apps/account
npx playwright test -c tests/e2e/playwright.config.ts tests/e2e/account-pages.spec.ts
```

最後のコマンドは管理画面の例です。変更した機能の spec も実行してください。全件実行するには末尾の spec パスを省きます。テストにはローカルの一時データを使います。

## プルリクエスト

- 目的、変更内容、検証コマンドと結果、未確認の点を記載してください。
- 読みやすい名前を使い、無関係な整形や重複処理を避けてください。
- 秘密情報、個人用設定、ビルド成果物、テスト出力を含めないでください。
- 投稿するコードは [MIT ライセンス](LICENSE) で提供できるものに限ります。第三者の権利とライセンス表示を尊重してください。

脆弱性の報告は [SECURITY.md](SECURITY.md) の非公開窓口を使ってください。
