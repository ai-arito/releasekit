# ReleaseKit 機能表

[検証手順](../SKILL.md) の Launch を使う。下表は PowerShell の $filter に代入するテスト名の正規表現。表のソースでは縦棒をエスケープしている。コピーには各機能ページの式を使う。テスト単位でアカウントが変わるので前のテストのデータには依存しない。

| サービス | 操作 | $filter |
|---|---|---|
| [Account](account.md) | パスキー復旧、既定ホーム、作品ホーム、即時作成、権限、API 連携、メール | `'ダイアログの閉じる\|owner edit action\|all account emails\|default home persists\|作品ホームは初回の4ツールを対等に扱い\|palette quick creation opens once\|stale bootstrap recovers\|verification renews signup\|API 連携の作成者と最終利用'` |
| [li1](li1.md) | 作成、QR、編集、複数ページの範囲選択、一括操作、予約の認可 | `'account integrated /app/links\|links preserve ordering across pages\|Links range selection\|Links bulk validates\|Links keeps the first 50\|Link copies the edited destination\|li1 hides other'` |
| [Banner](banner.md) | 即時作成、画像、翻訳、作品言語の復旧、一時停止、ページ移動 | `'account integrated /app/banners\|work language fence restores Banner\|banner pages keep\|palette quick creation opens once'` |
| [Logset](logset.md) | 作品ホーム、初回作成、編集、公開 URL、翻訳、告知画像、一覧キー操作 | `'changelogs uses the desktop studio\|palette opens the first changelog entry\|作品ホームは初回の4ツールを対等に扱い\|changelogs list shortcuts'` |
| [Clip](clip.md) | 作品一覧、設定、エラー統合、リリース比較、報告、一括処理、権限 | `'account integrated /app/clip\|Clip keeps long work\|Clip bulk triage\|Clip feedback triage\|Clip merge\|Clip compares releases'` |

公開側の配信と権限は Account の Playwright とは別に、Miniflare / Node の補完テスト（`apps/banner/tests/logset-edge.test.mjs`、`apps/li1/tests/public-redirect.test.mjs`、`apps/clip/tests/clip-raw-scope.test.mjs`）で確認する。

「追加」は既存 spec が自動実行しない操作。実施時は同じ spec の該当画面で Playwright の調査用ブレークポイントを使い、操作前後の画像と通信を別途保存する。未実施、到達不能、失敗、合格を導線別に分ける。公開 LP は /、/li1、/banner、/logset、/clip。管理画面の検証結果と区別する。
