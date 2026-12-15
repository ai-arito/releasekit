<h1 align="center">ReleaseKit</h1>
<p align="center"><strong>ゲームを出したあとも、作品ごとにお知らせと不具合をひとまとめ。</strong></p>
<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-323232"></a>
  <a href="docs/SELF-HOSTING.md"><img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers-f48120"></a>
  <a href="https://releasekit.app"><img alt="releasekit.app" src="https://img.shields.io/badge/releasekit.app-開く-29755a"></a>
</p>
<p align="center">
  <a href="https://releasekit.app">すぐ使ってみる</a> ·
  <a href="#できること">できること</a> ·
  <a href="docs/SELF-HOSTING.md">セルフホスト</a> ·
  <a href="https://github.com/ai-arito/releasekit/issues">不具合の報告・提案</a>
</p>

<p align="center">
  <img src="docs/images/demo.gif" width="760" alt="デモ作品のホームから、リンク、バナー、更新履歴、エラー監視を順に開く様子">
</p>

## できること

「体験版のリンク、もう製品版に変えたいな」。そんなときは、作品ホームから **リンク** を開いてみてください。ゲームに入れた短縮 URL はそのままで、行き先だけ変えられます。

| こんなとき | 開くところ |
| --- | --- |
| 体験版の配布が終わった | **リンク** で転送先を変えたり、いったん止めたりできます。 |
| タイトル画面でセールを知らせたい | **バナー** で作品や言語に合わせて告知画像を差し替えられます。 |
| 「今回のアップデートで何が変わったの？」 | **更新履歴** にバージョンごとの変更点を書いて、複数の言語で公開できます。 |
| 「プレイ中に落ちた」と連絡が来た | **エラー監視** でゲームから届いたエラーをまとめて確認できます。 |

[![デモ作品のホーム。4つの機能が並ぶライトモードの管理画面](docs/images/home.png)](docs/images/home.png)

## はじめてみる

### ① そのまま使う（おすすめ）

[releasekit.app を開く](https://releasekit.app) → ログイン → 作品を登録。まずは作品ホームの **リンク** から、ゲームの公式サイトに飛ぶ短縮 URL をひとつ作ってみましょう。

### ② 自分で建てる（セルフホスト）

自分のドメインで運用したい方は、Cloudflare Workers で動かせます。[セルフホスト手順](docs/SELF-HOSTING.md) に、ローカルでの起動から公開前の確認までまとめました。

## 開発・ライセンス

「こんな機能がほしい」「ここで迷った」も [Issues](https://github.com/ai-arito/releasekit/issues) へどうぞ。コードを変更するときは [開発ガイド](CONTRIBUTING.md) を、脆弱性を見つけたときは [非公開の報告手順](SECURITY.md) をご覧ください。

コードは [MIT License](LICENSE) です。個人でも会社でも無料で使えます。改造や再配布も自由です。配布時は著作権表示とライセンス文を同梱してください。

---

ReleaseKit brings short links, banners, multilingual changelogs and error reports together for each game.  
[Try ReleaseKit](https://releasekit.app) or [host it on Cloudflare Workers](docs/SELF-HOSTING.md).
