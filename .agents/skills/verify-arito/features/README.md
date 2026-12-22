# ReleaseKit 機能表

[検証手順](../SKILL.md) の Launch を使う。下表は PowerShell の $filter に代入するテスト名の正規表現。表のソースでは縦棒をエスケープしている。コピーには各機能ページの式を使う。テスト単位でアカウントが変わるので前のテストのデータには依存しない。

| サービス | 操作 | $filter |
|---|---|---|
| [Account](account.md) | パスキー、サークル、作品、権限、通知メール | `'ダイアログの閉じる\|owner edit action\|all account emails'` |
| [li1](li1.md) | リンク作成、QR、編集、予約、認可 | `'account integrated /app/links\|li1 hides other'` |
| [Banner](banner.md) | 画像、翻訳、表示期間、一時停止 | `'account integrated /app/banners\|banner pages keep'` |
| [Logset](logset.md) | 更新履歴、公開 URL、翻訳、告知画像 | `'changelogs uses the desktop studio'` |
| [Clip](clip.md) | エラー、報告、一括処理、権限 | `'account integrated /app/clip\|Clip bulk triage\|Clip feedback triage'` |

「追加」は既存 spec が自動実行しない操作。実施時は同じ spec の該当画面で Playwright の調査用ブレークポイントを使い、操作前後の画像と通信を別途保存する。未実施、到達不能、失敗、合格を導線別に分ける。公開 LP は /、/li1、/banner、/logset、/clip。管理画面の検証結果と区別する。
