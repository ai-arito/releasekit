import { Heading } from "@astryxdesign/core/Heading";
import { ArrowLeft } from "@phosphor-icons/react";
import { pageTitle, getService, safeReturnUrl } from "@service-arito/brand";
import { useEffect } from "react";
import { Link, useLocation } from "react-router-dom";
import { LandingLayout } from "../../components/landing-layout";
import "../../styles/docs.css";

const SECTIONS = [
  { id: "optional", title: "利用は任意です" },
  { id: "payload", title: "送信先と送る内容" },
  { id: "retention", title: "保存と利用条件" },
  { id: "verify", title: "候補の確認" },
] as const;

export function AiSearchInfoPage() {
  const location = useLocation();
  let overviewHref = "/app";
  const supplied: unknown = location.state?.overviewHref;
  if (typeof supplied === "string") {
    try {
      const origin = new URL(getService("account").href).origin;
      const url = new URL(safeReturnUrl(new URL(supplied, origin).href));
      if (url.origin === origin && url.pathname === "/app") overviewHref = url.pathname + url.search;
    } catch { }
  }

  useEffect(() => {
    document.title = pageTitle("account", "AI 検索の送信内容と入力の扱い");
  }, []);

  const tocList = (
    <ol className="docs-toc__list">
      {SECTIONS.map((section) => (
        <li key={section.id}>
          <a
            href={`#${section.id}`}
            onClick={(event) => {
              event.preventDefault();
              const target = document.getElementById(section.id);
              target?.scrollIntoView({ behavior: "auto" });
              target?.focus({ preventScroll: true });
              window.history.replaceState(null, "", `#${section.id}`);
            }}
          >
            {section.title}
          </a>
        </li>
      ))}
    </ol>
  );

  return (
    <LandingLayout>
      <div className="docs-layout docs-layout--legal">
        <article className="docs-article">
          <div className="docs-article__bar">
            <Link className="page-back" to={overviewHref}>
              <ArrowLeft size={16} aria-hidden="true" />概要へ戻る
            </Link>
          </div>

          <header className="docs-article__header">
            <Heading level={1}>AI 検索の送信内容と入力の扱い</Heading>
          </header>

          <details className="docs-toc-mobile">
            <summary>このページの目次</summary>
            {tocList}
          </details>

          <div className="docs-body">
            <section className="docs-section">
              <Heading level={2} id="optional" tabIndex={-1}>利用は任意です</Heading>
              <p>概要の「AI で設定画面を探す」は、入力を送信したときだけ AI で設定画面の候補を探します。この説明を開くことや入力することだけでは送信しません。候補を選ぶまで移動せず、設定も変更しません。通常のメニューから同じ設定画面を開けます。</p>
            </section>
            <section className="docs-section">
              <Heading level={2} id="payload" tabIndex={-1}>送信先と送る内容</Heading>
              <p>ReleaseKit が入力文（前後の空白を除き、最大 200文字）と、現在の権限で開ける画面の固定説明・画面 ID・判定指示を Cloudflare Workers AI へ送信します。</p>
              <p>利用者名・メールアドレス・サークル名・作品名・対象 ID・設定値を自動で追加しません。ただし、入力文に書いた内容はそのまま送るため、個人情報や秘密は入力しないでください。</p>
            </section>
            <section className="docs-section">
              <Heading level={2} id="retention" tabIndex={-1}>保存と利用条件</Heading>
              <p>ReleaseKit は入力文を保存しません。利用者・サークル・作品の ID と、判定結果・候補の画面 ID・モデル版・トークン数・所要時間・選んだ画面と時刻を記録します。記録は 90日後に定期処理で削除し、利用者・サークル・作品の削除にも連動します。</p>
              <p>Cloudflare は、明示的な同意なしに Workers AI への入力や出力をモデルの学習やサービス改善に利用しないと案内しています。利用条件は Cloudflare の説明をご確認ください。</p>
              <p><a className="link" href="https://developers.cloudflare.com/workers-ai/platform/data-usage/">Cloudflare Workers AI のデータの扱い</a></p>
            </section>
            <section className="docs-section">
              <Heading level={2} id="verify" tabIndex={-1}>候補の確認</Heading>
              <p>AI の候補には誤りがあり得ます。目的に合うか確認してから開いてください。</p>
            </section>
          </div>
        </article>

        <aside className="docs-toc-rail">
          <nav className="docs-toc-rail__inner" aria-label="このページの目次">
            <p className="docs-toc-rail__title">このページの目次</p>
            {tocList}
          </nav>
        </aside>
      </div>
    </LandingLayout>
  );
}
