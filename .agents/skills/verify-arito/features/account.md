# Account

パスキーでログインし、サークルに作品を登録する。メンバーの編集画面と通知メールの表示も確認する。

## Sub-features

- `login` 仮想パスキーで概要を開く。
- `work` 作品の作成を取り消し、必須入力を確認して保存する。
- `members` 役割と権限を明暗両テーマで開く。
- `mail` 全 14 テンプレート（登録、ログイン、パスキー追加コード、メール変更・取消・復元、セキュリティ通知、招待、削除と復元）を描画する。

## How to get to it (user POV)

- /login で「パスキーでログイン」を押し、/app の「概要」へ進む。
- /app/circles から「UI 検証サークル」を開き、作品一覧またはメンバー一覧へ進む。
- メールは受信者が読む HTML とプレーンテキストを確認する。

## Driving it with Playwright

Preconditions: Launch で `$filter='ダイアログの閉じる|owner edit action|all account emails|default home persists|作品ホームは初回の4ツールを対等に扱い|palette quick creation opens once|stale bootstrap recovers|verification renews signup|API 連携の作成者と最終利用'` を使う。Doctor 通過後、認証が必要なテストだけ owner を作る。support/fixtures.ts は初回ツアーを Escape で閉じる。

- **ログイン**　support/fixtures.ts の `page.getByRole('button',{name:'パスキーでログイン',exact:true})` で /api/v1/auth/passkey/login/verify の成功と「概要」見出しを確認する。
- **既定ホーム**　/app/account/profile の `#default-home-service` で「リンク」を選び、再読込後も選択が残ることを確認する。ログイン済みで /app と /login を開くと /app/links に移る。概要を明示して開くには /app?from=account を使う。
- **登録の復旧**　passkey-register-recovery.spec.ts で /register/passkey を開く。ログインが切れたら「もう一度ログイン」からメール認証を経て鍵を登録する。登録期限が切れたら「登録をやり直す」で再開する。
- **作品**　astryx.spec.ts で /app/circles/:circleId/works の「作品を作成」を押す。同名の dialog を Escape で閉じて開き直す。「作成」を空で押すと `dialog.getByLabel('作品名')` にフォーカスが戻る。「ダイアログから作成した作品」を入力し、POST 成功、再読込後の同名リンク、GET /api/v1/circles/:circleId/works の本文を照合する。
- **作品ホーム**　/app/circles/:circleId/works/:workId（`WorkHomeCockpit`）で初回の「リンクを作る」「バナーを作る」「更新履歴を書く」「セットアップ →」がすべて同じスタイル（`.btn--secondary`）で並ぶことを確認する。末尾に `#languages` を付けて対応言語へ進む。
- **即時作成**　account-pages.spec.ts の作品ホームで `Meta+k` または `/` を押してコマンドパレットを開く。作成先と同じ画面で選び直しても、1 回の選択で作成画面が一度だけ開く。
- **API 連携**　開発者モードで /app/circles/:circleId/integrations の一覧と詳細を開く。「作成者」に退会後は「元メンバー」、アカウント削除後は「削除済みユーザー」が表示され、メールアドレスが出ないことを確認する。前回の記録から 5 分経つ前に同じ連携を使っても「最終利用」は更新されない。
- **権限**　members.spec.ts で /app/circles/:circleId/members の button「UI 検証ユーザーを編集」を押す。dialog「UI 検証ユーザーさんの役割と権限」が表示され、Escape で閉じる。owner-edit-dark-390x844.png と light 版でボタンと行を見比べる。390 × 844 の明暗で「メンバー」見出し、招待ボタン、メンバーカードの左端が揃うことを確認する。追加で編集ボタンの高さを `await edit.evaluate(el => el.getBoundingClientRect().height)` で読み、44 px 未満なら報告する。
- **メール**　releasekit-brand.spec.ts の各 test.step で `page.setContent(html)` 後の body が ReleaseKit で始まり、HTML、DOM、テキストに旧表記がないことを確認する。最後の画像だけで全テンプレートを判定しない。

## Gotchas

- localhost 用の鍵はテストごとに生成する。実際のユーザーの認証器は使わない。
- owner の編集画面を開くだけでは閲覧者の操作拒否を証明できない。[Clip](clip.md) の閲覧専用メンバーも確認する。
- メールの宛先は架空。受信や配送は検証しない。
