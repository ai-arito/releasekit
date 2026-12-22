import { copyText } from "../shared/clipboard";
import { pageTitle } from "@service-arito/brand";
import "../shared/styles.css";
import "./styles.css";
import { ArrowLeft, ArrowUpRight, CaretDown, Check, Copy } from "@phosphor-icons/react";
import { buttonClass, IconButton, ServiceGlyph, Tag } from "@service-arito/ui";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";

const ENDPOINT_SNIPPET = `GET https://logset.releasekit.example.com/o/{publicId}.json
GET https://logset.releasekit.example.com/o/{publicId}.json?channel=stable&platform=windows`;

const TS_SNIPPET = `const url = "https://logset.releasekit.example.com/o/{publicId}.json";
const res = await fetch(url, {
  cache: "no-store",
  headers: savedEtag ? { "If-None-Match": savedEtag } : {},
});
if (res.status === 200) {
  const data = await res.json();
  // data.entries[].localizations[locale].content はプレーンテキストとして textContent 等で描画してください
}`;

const CURL_SNIPPET = `curl -i "https://logset.releasekit.example.com/o/{publicId}.json?channel=stable&platform=windows"`;

const TOC_ITEMS = [
  { id: "nocode", label: "そのままリンクを貼る" },
  { id: "workflow", label: "運用の流れ（3 ステップ）" },
  { id: "developer", label: "プログラムから JSON を読む" },
] as const;

function GuideCodeBlock({ label, code }: { label: string; code: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  const copied = copyState === "copied";

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopyState("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function handleCopy() {
    if (copyState === "copying") return;
    setCopyState("copying");
    setCopyState(await copyText(code) ? "copied" : "failed");
  }

  return (
    <div className="guide-code-block">
      <div className="guide-code-block__bar">
        <div className="guide-code-block__label">
          {label}
          {copyState === "failed" && <div className="field__error" role="alert">コピーできませんでした。</div>}
        </div>
        <IconButton label={copied ? "コピーしました" : `${label}をコピー`} onClick={() => void handleCopy()}>
          {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </IconButton>
      </div>
      <pre tabIndex={0} role="region" aria-label={label}><code>{code}</code></pre>
    </div>
  );
}

export function GuidePage() {
  const location = useLocation();
  const [devOpen, setDevOpen] = useState(() => location.hash === "#developer");

  useEffect(() => {
    document.title = pageTitle("logset", "公開ページの使い方");
  }, []);

  useEffect(() => {
    if (location.hash === "#developer") setDevOpen(true);
  }, [location.hash]);

  return (
    <div className="guide-shell">
      <a className="skip-link" href="#guide-main">本文へ移動</a>
      <header className="guide-topbar">
        <Link className="guide-brand" to="/app/changelogs">
          <ServiceGlyph icon="history" size={20} />
          <span>更新履歴</span>
        </Link>
        <Link className={buttonClass({ variant: "secondary", size: "sm" })} to="/app/changelogs">
          <ArrowLeft size={16} aria-hidden="true" />
          管理画面へ
        </Link>
      </header>

      <div className="guide-docs-layout">
        <main id="guide-main" tabIndex={-1} className="guide-article">
          <header className="guide-article__header">
            <div className="guide-article__meta">
              <Tag tone="outline">ドキュメント</Tag>
              <Tag tone="outline">コード不要</Tag>
            </div>
            <h1>公開ページの使い方</h1>
            <p className="guide-lead">
              更新履歴を公開すると、プレイヤーがそのままブラウザで読める公開ページ（HTML）が自動で用意されます。プログラムの知識は不要です。
            </p>
          </header>

          <details className="guide-toc-mobile">
            <summary>
              <span>このページの目次</span>
              <CaretDown size={16} className="disclosure-caret" aria-hidden="true" />
            </summary>
            <ol className="guide-toc__list">
              {TOC_ITEMS.map((item) => (
                <li key={item.id}>
                  <a href={`#${item.id}`} onClick={item.id === "developer" ? () => setDevOpen(true) : undefined}>
                    {item.label}
                  </a>
                </li>
              ))}
            </ol>
          </details>

          <section id="nocode" className="guide-section" aria-labelledby="guide-nocode-heading">
            <h2 id="guide-nocode-heading">1. そのままリンクを貼る（RPGツクール・ティラノ・BOOTH・ふりーむ・PLiCy 向け）</h2>
            <p className="guide-lead">
              公開した更新履歴は、ライト／ダーク表示やスマートフォン画面にも自動で最適化されます。
            </p>
          </section>

          <section id="workflow" className="guide-section" aria-labelledby="guide-workflow-heading">
            <h2 id="guide-workflow-heading">運用の流れ（3 ステップ）</h2>
            <ol className="guide-step-cards">
              <li className="guide-step-card">
                <span className="guide-step-card__num num" aria-hidden="true">01</span>
                <div className="guide-step-card__body">
                  <h3>公開ページ URL をコピーする</h3>
                  <p>
                    管理画面の上部にある「公開ページ」の URL（<code>https://logset.releasekit.example.com/p/…</code>）をコピーします。
                    リンク先をあとから差し替えたい場合は「固定リンク」を発行して使うこともできます。
                  </p>
                </div>
              </li>
              <li className="guide-step-card">
                <span className="guide-step-card__num num" aria-hidden="true">02</span>
                <div className="guide-step-card__body">
                  <h3>配布ページやゲーム内にそのまま貼る</h3>
                  <ul className="guide-bullets">
                    <li>BOOTH・ふりーむ！・PLiCy・ノベルゲームコレクションなどの作品説明欄に URL を貼ります。</li>
                    <li>RPGツクール MZ / MV やティラノスクリプトでは、タイトル画面やメニューから「URL を開く」リンク先として設定します。</li>
                  </ul>
                </div>
              </li>
              <li className="guide-step-card">
                <span className="guide-step-card__num num" aria-hidden="true">03</span>
                <div className="guide-step-card__body">
                  <h3>更新時は管理画面で追記・公開するだけ</h3>
                  <p>
                    新しいバージョンを追加して公開すると、公開ページがすぐに最新化されます。ゲーム本体の再ビルドや URL の貼り直しは不要です。
                    書きかけのパッチノートは「下書き」として安全に保存できます。
                  </p>
                </div>
              </li>
            </ol>
          </section>

          <section id="developer" className="panel panel__body guide-dev-panel" aria-labelledby="guide-dev-heading">
            <details
              className="guide-dev-details"
              open={devOpen}
              onToggle={(event) => setDevOpen(event.currentTarget.open)}
            >
              <summary>
                <span id="guide-dev-heading" className="guide-dev-title">2. プログラムから JSON を読み込む（開発者向け）</span>
                <CaretDown size={16} className="disclosure-caret" aria-hidden="true" />
              </summary>
              <div className="guide-dev-body">
                <p className="guide-lead">
                  ゲーム内 UI に更新履歴を直接組み込みたい場合は、認証不要の公開 JSON エンドポイントを取得できます。
                </p>

                <h3>エンドポイント</h3>
                <GuideCodeBlock label="エンドポイント" code={ENDPOINT_SNIPPET} />

                <div className="guide-table-wrap" tabIndex={0}>
                  <table className="guide-table">
                    <thead>
                      <tr>
                        <th scope="col">クエリ</th>
                        <th scope="col">値</th>
                        <th scope="col">説明</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><code>channel</code></td>
                        <td><code>stable</code> / <code>beta</code> / <code>alpha</code> / <code>test</code></td>
                        <td>指定チャンネル向け（および全チャンネル向け）に絞り込みます。</td>
                      </tr>
                      <tr>
                        <td><code>platform</code></td>
                        <td><code>windows</code> / <code>macos</code> / <code>web</code> 等</td>
                        <td>指定プラットフォーム向け（および全対象）に絞り込みます。</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <ul className="guide-bullets">
                  <li>下書き（<code>status: &quot;draft&quot;</code>）および公開日時が未来の予約エントリは含まれません。</li>
                  <li><code>title</code> と <code>content</code> はプレーンテキストです。HTML として解釈せず必ずエスケープして表示してください。</li>
                </ul>

                <h3>キャッシュ（ETag）・CORS</h3>
                <ul className="guide-bullets">
                  <li><code>Cache-Control: public, max-age=0, must-revalidate</code> と <code>ETag</code> を返します。次回取得時に <code>If-None-Match</code> を送ると未変更時は <code>304</code> を返します。</li>
                  <li><code>Access-Control-Allow-Origin: *</code> に対応しているため、Web ブラウザや Unity WebGL から直接 <code>fetch</code> できます（独自リクエストヘッダーは <code>If-None-Match</code> のみ許可）。</li>
                  <li>取得上限は接続元 IP ごとに 300 回/分です（超過時は <code>429 RATE_LIMITED</code> と <code>Retry-After</code>）。</li>
                </ul>

                <h3>取得例（TypeScript / ブラウザ）</h3>
                <GuideCodeBlock label="TypeScript" code={TS_SNIPPET} />

                <h3>取得例（curl）</h3>
                <GuideCodeBlock label="curl" code={CURL_SNIPPET} />

                <p className="guide-doc-link">
                  <a className="more-link" href="https://logset.releasekit.example.com/docs/public-json.md" target="_blank" rel="noreferrer">
                    詳細な公開 JSON 仕様（Unity C# サンプル・全フィールド一覧）を開く
                    <ArrowUpRight size={16} aria-hidden="true" />
                  </a>
                </p>
              </div>
            </details>
          </section>
        </main>

        <aside className="guide-toc-rail" aria-label="目次">
          <div className="guide-toc-rail__inner">
            <p className="guide-toc-rail__title">このページの目次</p>
            <ol className="guide-toc__list">
              {TOC_ITEMS.map((item) => (
                <li key={item.id}>
                  <a href={`#${item.id}`} onClick={item.id === "developer" ? () => setDevOpen(true) : undefined}>
                    {item.label}
                  </a>
                </li>
              ))}
            </ol>
          </div>
        </aside>
      </div>
    </div>
  );
}

export default GuidePage;
