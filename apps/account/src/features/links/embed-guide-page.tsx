import "./styles.css";
import { pageTitle, ACCOUNT_ORIGIN } from "@service-arito/brand";
import { Brand, buttonClass, Button, Notice, Tabs, Tag, type TabOption } from "@service-arito/ui";
import { ArrowLeft, ArrowRight } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { guideReturn } from "./lib/guide-return";

type GuideTab = "nocode" | "developer";

const GUIDE_TABS: readonly TabOption[] = [
  { id: "nocode", label: "そのまま使う（ノーコード）", panelId: "guide-panel-nocode" },
  { id: "developer", label: "プログラムから読み込む（開発者向け）", panelId: "guide-panel-developer" },
];

const DEV_TOC: readonly { id: string; label: string; opensAutomation?: boolean }[] = [
  { id: "response", label: "応答（HTTP ステータス）" },
  { id: "timing", label: "切り替えの反映" },
  { id: "cors", label: "ブラウザから読む（CORS）" },
  { id: "query", label: "クエリの引き継ぎ" },
  { id: "errors", label: "エラーの扱い" },
  { id: "rate-limit", label: "回数制限" },
  { id: "public-json", label: "バナー・更新履歴と組み合わせる" },
  { id: "code", label: "コード例" },
  { id: "automation", label: "API・Remote MCP で自動化", opensAutomation: true },
];

const DEVELOPER_ANCHORS = new Set(DEV_TOC.map(item => item.id));

function initialTabFromHash(): GuideTab {
  if (typeof window === "undefined" || !window.location.hash) return "nocode";
  try {
    const heading = decodeURIComponent(window.location.hash.slice(1));
    return DEVELOPER_ANCHORS.has(heading) ? "developer" : "nocode";
  } catch {
    return "nocode";
  }
}

export function EmbedGuidePage() {
  const { search } = useLocation();
  const [current, setCurrent] = useState(Date.now);
  const [tab, setTab] = useState<GuideTab>(initialTabFromHash);
  const [automationOpen, setAutomationOpen] = useState(() =>
    typeof window !== "undefined" && window.location.hash === "#automation",
  );
  const back = guideReturn(search, current);

  useEffect(() => {
    setCurrent(Date.now());
    if (back.expiresAt === null) return;
    const timer = setTimeout(() => setCurrent(Date.now()), Math.max(0, back.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [search, back.expiresAt]);

  useEffect(() => {
    document.title = pageTitle("li1", "リンクの使い方・埋め込みガイド");
    if (!window.location.hash) return;
    let heading: string;
    try { heading = decodeURIComponent(window.location.hash.slice(1)); }
    catch { return; }
    if (DEVELOPER_ANCHORS.has(heading)) {
      setTab("developer");
      if (heading === "automation") setAutomationOpen(true);
    }
    requestAnimationFrame(() => {
      document.getElementById(heading)?.scrollIntoView();
    });
  }, []);

  function openDeveloperTab(anchor?: string) {
    setTab("developer");
    if (anchor === "automation") setAutomationOpen(true);
    if (anchor) {
      requestAnimationFrame(() => {
        document.getElementById(anchor)?.scrollIntoView();
      });
    }
  }

  const tocList = (
    <ul className="guide-toc__list">
      {DEV_TOC.map(item => (
        <li key={item.id}>
          <a href={`#${item.id}`} onClick={item.opensAutomation ? () => setAutomationOpen(true) : undefined}>
            {item.label}
          </a>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="guide-page li1-guide-page">
      <header className="guide-page__header">
        <div className="guide-page__header-inner">
          <Brand service="li1" href={back.path} />
          <Link className={buttonClass({ variant: "ghost", size: "sm" })} to={back.path}>
            <ArrowLeft size={16} aria-hidden="true" />管理画面へ
          </Link>
        </div>
      </header>

      <main className="guide">
        <div className="guide__article-header">
          <div className="guide__article-meta">
            <Tag tone="outline">ガイド</Tag>
            <Tag tone="neutral">ログイン不要</Tag>
          </div>
          <h1>リンクの使い方・埋め込みガイド</h1>
          {back.notice && <Notice tone="info">{back.notice}</Notice>}
          <p className="guide__lead">
            <code>links.releasekit.example.com</code> の固定 URL を使うと、ゲームや印刷物を作り直さずにリンク先だけを差し替えられます。まずはそのまま貼って使う手順からご案内します。
          </p>
          <div className="guide__tabs">
            <Tabs label="ガイドの表示切り替え" options={GUIDE_TABS} value={tab} onChange={value => setTab(value as GuideTab)} />
          </div>
        </div>

        <div id="guide-panel-nocode" role="tabpanel" aria-labelledby="guide-panel-nocode-tab" hidden={tab !== "nocode"} className="guide__panel guide__panel--single">
          <section className="guide__section" aria-labelledby="nocode-steps">
            <h2 id="nocode-steps">そのまま使う（RPGツクール・ティラノ・配布ページなど）</h2>
            <p>プログラミングは不要です。次の 3 ステップですぐに使えます。</p>
            <ol className="guide__steps">
              <li className="guide__step-card">
                <span className="guide__step-num num" aria-hidden="true">01</span>
                <div className="guide__step-body">
                  <h3>固定 URL（または QR コード）を用意する</h3>
                  <p>管理画面でリンクを作成し、発行された固定 URL（<code>https://links.releasekit.example.com/...</code>）をコピーします。</p>
                  <p>チラシ・同人誌・エンディング画面に載せたいときは、リンク一覧の QR コードから PNG（1,024px）または SVG をダウンロードできます。</p>
                </div>
              </li>
              <li className="guide__step-card">
                <span className="guide__step-num num" aria-hidden="true">02</span>
                <div className="guide__step-body">
                  <h3>ゲームや配布ページに貼り付ける</h3>
                  <ul>
                    <li><strong>RPGツクール MZ / MV</strong>：「URL を開く」系のプラグインや外部リンク機能に固定 URL を貼り付けます。</li>
                    <li><strong>ティラノスクリプト／ティラノビルダー</strong>：<code>[web url=&quot;https://links.releasekit.example.com/...&quot;]</code> や外部リンク設定に固定 URL を貼り付けます。</li>
                    <li><strong>配布ページ・SNS</strong>：BOOTH・ふりーむ・ノベコレ・X（Twitter）プロフィール・動画の概要欄などにそのまま貼ります。</li>
                  </ul>
                </div>
              </li>
              <li className="guide__step-card">
                <span className="guide__step-num num" aria-hidden="true">03</span>
                <div className="guide__step-body">
                  <h3>リンク先を変えたいときは管理画面で差し替えるだけ</h3>
                  <p>配信開始やセールのタイミングで、管理画面から行き先の URL を書き換えます。ゲームの再ビルドやチラシの刷り直しは不要です。</p>
                  <p>変更は保存後、通常 5 分以内（多くの場合はすぐ）に切り替わります。日時を指定して自動で切り替える予約機能も使えます。</p>
                </div>
              </li>
            </ol>
          </section>
          <div className="guide__switch-callout">
            <p>Unity・Godot・Web アプリなど、プログラムから固定 URL 経由でデータを読み込む場合は開発者向け仕様をご覧ください。</p>
            <Button variant="secondary" size="sm" onClick={() => openDeveloperTab("response")}>
              開発者向け仕様を見る<ArrowRight size={16} aria-hidden="true" />
            </Button>
          </div>
        </div>

        <div id="guide-panel-developer" role="tabpanel" aria-labelledby="guide-panel-developer-tab" hidden={tab !== "developer"} className="guide__dev-layout">
            <div className="guide__panel">
              <p className="guide__lead">ゲームや Web アプリから固定 URL 経由で公開 JSON などを取得する場合の技術仕様です。</p>

              <details className="guide-toc-mobile">
                <summary>このページの目次</summary>
                <nav className="guide__toc" aria-label="目次（折りたたみ）">
                  {tocList}
                </nav>
              </details>

              <section className="guide__section" aria-labelledby="response">
                <h2 id="response">応答（HTTP ステータス）</h2>
                <p><code>https://links.releasekit.example.com/{"{コード}"}</code>（コードは 7 文字）へのアクセスには次の応答を返します。認証も Cookie も使いません。</p>
                <div className="guide__table"><table role="table">
                  <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">状況</th><th scope="col" role="columnheader">ステータス</th><th scope="col" role="columnheader">内容</th></tr></thead>
                  <tbody role="rowgroup">
                    <tr role="row"><td role="cell" data-label="状況">転送中</td><td role="cell" data-label="ステータス">302</td><td role="cell" data-label="内容"><code>Location</code> にリンク先。本文なし</td></tr>
                    <tr role="row"><td role="cell" data-label="状況">コードが無い・削除済み</td><td role="cell" data-label="ステータス">404</td><td role="cell" data-label="内容">「このリンクは無効です」</td></tr>
                    <tr role="row"><td role="cell" data-label="状況">運営者が停止したリンク</td><td role="cell" data-label="ステータス">410</td><td role="cell" data-label="内容">「このリンクは運営者が停止しました」</td></tr>
                    <tr role="row"><td role="cell" data-label="状況">サークルの削除手続き中</td><td role="cell" data-label="ステータス">410</td><td role="cell" data-label="内容">「このリンクは現在利用できません」</td></tr>
                    <tr role="row"><td role="cell" data-label="状況">リンクを管理する人が一時停止中</td><td role="cell" data-label="ステータス">503</td><td role="cell" data-label="内容">「このリンクは現在一時停止中です」</td></tr>
                    <tr role="row"><td role="cell" data-label="状況">アクセスが多すぎる</td><td role="cell" data-label="ステータス">429</td><td role="cell" data-label="内容"><code>Retry-After: 60</code></td></tr>
                    <tr role="row"><td role="cell" data-label="状況">GET・HEAD・OPTIONS 以外</td><td role="cell" data-label="ステータス">405</td><td role="cell" data-label="内容">—</td></tr>
                  </tbody>
                </table></div>
                <p>302 は一時的な転送のため、ブラウザや HTTP クライアントに転送先が記憶されません。JavaScript の <code>fetch</code>、Unity の <code>UnityWebRequest</code>、Godot の <code>HTTPRequest</code> は転送を自動で追い、最後にリンク先の応答を受け取ります。</p>
              </section>

              <section className="guide__section" aria-labelledby="timing">
                <h2 id="timing">切り替えの反映</h2>
                <ul>
                  <li>応答には <code>Cache-Control: no-store</code> が付くため、ブラウザやアプリには保存されません。毎回 <code>links.releasekit.example.com</code> に問い合わせます。</li>
                  <li><code>links.releasekit.example.com</code> の配信拠点（Cloudflare の Edge）は、転送と 410 を最大 1 時間キャッシュします。コード形式に合う URL の 404・429・503（一時停止中）はキャッシュしません。コード形式に合わないパスの 404 は最大 5 分キャッシュします。</li>
                  <li>リンク先の変更、クエリ引き継ぎの変更、削除は、保存と同時にキャッシュの消去を予約し、<strong>通常 5 分以内</strong>に切り替わります。消去が失敗し続けたときは、<strong>最大 1 時間</strong>前のリンク先が返ることがあります。</li>
                  <li>作ったばかりの固定 URL はすぐに転送されます。一時停止は通常 5 分以内に効き、再開はすぐに効きます。</li>
                  <li>管理画面では、日時を指定してリンク先を切り替える予約（任意で元に戻す日時も）ができます。指定した時刻を過ぎてから通常 5 分以内に切り替わります。</li>
                  <li>リンク先のキャッシュは別に効きます。バナーの公開 JSON は CDN で最長 1 時間（バナーの変更で入れ替わります）、ブラウザで最長 1 分キャッシュされます。</li>
                  <li>イベントやセールの開始時刻に合わせて切り替えるときは、5 分ほどのずれを見込んでください。</li>
                </ul>
              </section>

              <section className="guide__section" aria-labelledby="cors">
                <h2 id="cors">ブラウザから読む（CORS）</h2>
                <p>WebGL ビルドや Web サイトから読むときは、ブラウザの CORS の制限を受けます。PC・スマホのネイティブビルドには関係ありません。</p>
                <ul>
                  <li>すべての応答に <code>Access-Control-Allow-Origin: *</code> を付けます。</li>
                  <li><code>OPTIONS</code>（プリフライト）には 204 を返します。<code>Access-Control-Allow-Methods: GET, HEAD, OPTIONS</code>、<code>Access-Control-Allow-Headers</code> には求められたヘッダーをそのまま、<code>Access-Control-Max-Age: 86400</code> を返します。</li>
                  <li>認証情報を付けて送らないでください。<code>fetch</code> の <code>credentials: &quot;include&quot;</code> や <code>withCredentials = true</code> では <code>*</code> が効かず失敗します。</li>
                  <li><strong>リダイレクト先の本文を読めるかどうかは、リダイレクト先の CORS で決まります。</strong>バナーと更新履歴の公開 JSON は <code>*</code> を返すため読めます。ご自身のサーバーをリンク先にするときは、そのサーバーで <code>Access-Control-Allow-Origin</code> を返してください。別のオリジンへ転送されたあとのリクエストは <code>Origin: null</code> になるため、リダイレクト先は <code>*</code>（または <code>null</code>）を許可する必要があります。</li>
                  <li>独自ヘッダー（<code>X-Game-Version</code> など）を付けるとプリフライトが走ります。<code>links.releasekit.example.com</code> は許可しますが、リダイレクト先も同じヘッダーを許可していないと失敗します。独自ヘッダーを付けずに GET するのが確実です。<code>Accept</code> はプリフライトになりません。</li>
                  <li><code>UnityWebRequest</code>：WebGL ではブラウザの通信で動くため、上の制限を受けます。ほかのプラットフォームでは <code>redirectLimit</code>（既定 32）まで転送を追います。</li>
                  <li>Godot：<code>HTTPRequest</code> は <code>max_redirects</code>（既定 8）まで転送を追います。<code>HTTPClient</code> は追わないため、<code>Location</code> を読んでご自身でリクエストし直してください。Web 書き出しではブラウザの制限を受けます。</li>
                </ul>
              </section>

              <section className="guide__section" aria-labelledby="query">
                <h2 id="query">クエリの引き継ぎ</h2>
                <p>リンクの詳細設定にある「クエリを引き継ぐ」（既定はオフ）をオンにすると、固定 URL に付けたクエリをリンク先へ渡します。オフのときは破棄します。管理画面ではリンクの作成・編集、API・MCP では <code>forwardQuery</code> で設定できます。</p>
                <ul>
                  <li>固定 URL のクエリのうち、<strong>リンク先に無いキーだけを追加</strong>します。</li>
                  <li>リンク先に同じキーがあれば、リンク先の値のままになります。固定 URL 側の値は使われません。</li>
                </ul>
                <div className="guide__table"><table role="table">
                  <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">リンク先</th><th scope="col" role="columnheader">アクセスした固定 URL</th><th scope="col" role="columnheader">転送先</th></tr></thead>
                  <tbody role="rowgroup">
                    <tr role="row"><td role="cell" data-label="リンク先"><code>…/banners.json</code></td><td role="cell" data-label="アクセスした固定 URL"><code>links.releasekit.example.com/AbCdEf1?locale=en</code></td><td role="cell" data-label="転送先"><code>…/banners.json?locale=en</code></td></tr>
                    <tr role="row"><td role="cell" data-label="リンク先"><code>…/banners.json?locale=ja</code></td><td role="cell" data-label="アクセスした固定 URL"><code>links.releasekit.example.com/AbCdEf1?locale=en</code></td><td role="cell" data-label="転送先"><code>…/banners.json?locale=ja</code></td></tr>
                    <tr role="row"><td role="cell" data-label="リンク先"><code>…/banners.json?locale=ja</code></td><td role="cell" data-label="アクセスした固定 URL"><code>links.releasekit.example.com/AbCdEf1?platform=steam</code></td><td role="cell" data-label="転送先"><code>…/banners.json?locale=ja&amp;platform=steam</code></td></tr>
                  </tbody>
                </table></div>
                <Notice tone="info"><span>バナーの公開 JSON を <code>?locale=ja</code> 付きでリンク先に登録すると、ゲームから <code>locale</code> を切り替えられません（2 行目）。言語を切り替える場合は、リンク先から <code>locale</code> を外して「クエリを引き継ぐ」をオンにし、ゲーム側で必ず <code>locale</code> を付けてください。付け忘れるとバナーの公開 JSON は 400（<code>INVALID_LOCALE</code>）を返します。言語ごとに固定 URL を分ける方法もあります。</span></Notice>
                <p>更新履歴の公開 JSON は <code>channel</code>・<code>platform</code> 以外のキーを付けると 422（<code>UNSUPPORTED_QUERY</code>）を返します。更新履歴に向けた固定 URL には、この 2 つ以外のクエリを付けないでください。</p>
              </section>

              <section className="guide__section" aria-labelledby="errors">
                <h2 id="errors">エラーの扱い</h2>
                <p>ステータスが 200 以外の場合は、前回取得できた内容を使い続けるか、表示しない作りにしてください。リダイレクト先のエラー（バナーの公開 JSON の 400 など）も同様です。</p>
                <ul>
                  <li>404：コードが無いか削除済みです。再試行しても直りません。</li>
                  <li>410：運営者が停止した、またはサークルの削除手続き中です。再試行しても直りません。運営者が停止したリンクは、管理画面の一覧に「運営者が停止中」と出ます。</li>
                  <li>503：リンクを管理する人が一時停止しています。再開すれば同じ固定 URL で転送に戻るため、時間をおいて再試行して構いません。停止中の応答はキャッシュされないため、再開後の次のアクセスから転送されます。管理画面の一覧には「一時停止中」と出ます。</li>
                  <li>429：<code>Retry-After</code> の秒数（60）待ってから再試行してください。ブラウザのスクリプトからも <code>Retry-After</code> を読めます。</li>
                </ul>
                <p>コード形式（7 文字の英数字・アンダースコア・ハイフン）に合わないパスは、短いテキストの 404 を返します。コード形式に合う URL の 404・410・429・503 の本文は、通常は案内用の HTML ページです。<code>Accept</code> で <code>application/json</code> を <code>text/html</code> より優先して求めると、JSON で返します。<code>*/*</code> だけのとき（<code>fetch</code> の既定）や、ブラウザでページを開いたときは HTML のままです。</p>
                <pre tabIndex={0} role="region" aria-label="エラー応答の JSON 例"><code>{`HTTP/1.1 410 Gone
Content-Type: application/json; charset=utf-8

{"error":{"code":"LINK_STOPPED","message":"このリンクは運営者が停止しました。"}}`}</code></pre>
                <div className="guide__table"><table role="table">
                  <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">code</th><th scope="col" role="columnheader">ステータス</th><th scope="col" role="columnheader">意味</th></tr></thead>
                  <tbody role="rowgroup">
                    <tr role="row"><td role="cell" data-label="code"><code>LINK_NOT_FOUND</code></td><td role="cell" data-label="ステータス">404</td><td role="cell" data-label="意味">コードが無い・削除済み</td></tr>
                    <tr role="row"><td role="cell" data-label="code"><code>LINK_STOPPED</code></td><td role="cell" data-label="ステータス">410</td><td role="cell" data-label="意味">運営者が停止した</td></tr>
                    <tr role="row"><td role="cell" data-label="code"><code>LINK_UNAVAILABLE</code></td><td role="cell" data-label="ステータス">410</td><td role="cell" data-label="意味">サークルの削除手続き中</td></tr>
                    <tr role="row"><td role="cell" data-label="code"><code>LINK_PAUSED</code></td><td role="cell" data-label="ステータス">503</td><td role="cell" data-label="意味">リンクを管理する人が一時停止している</td></tr>
                    <tr role="row"><td role="cell" data-label="code"><code>RATE_LIMITED</code></td><td role="cell" data-label="ステータス">429</td><td role="cell" data-label="意味">アクセスが多すぎる</td></tr>
                  </tbody>
                </table></div>
              </section>

              <section className="guide__section" aria-labelledby="rate-limit">
                <h2 id="rate-limit">回数制限</h2>
                <ul>
                  <li>Edge のキャッシュに当たらなかったアクセスだけを、IP アドレスごとに 1 分 120 回まで受け付けます。キャッシュに当たったアクセスは数えません。</li>
                  <li>超えると 429（<code>Retry-After: 60</code>）を返します。</li>
                  <li>起動時や画面を開いたときに 1 回取得すれば十分です。短い間隔で繰り返し取得しないでください。</li>
                  <li>リダイレクト先にも別の制限があります（バナーの公開 JSON はキャッシュに当たらない読み込みが IP ごとに 1 分 300 回まで）。</li>
                </ul>
              </section>

              <section className="guide__section" aria-labelledby="public-json">
                <h2 id="public-json">バナー・更新履歴と組み合わせる</h2>
                <h3>バナー（banner.arito）</h3>
                <ol>
                  <li>リンク先に、<code>locale</code> を外した公開 JSON の URL を登録します。<br /><code>https://banner.releasekit.example.com/public/v1/works/{"{作品ID}"}/banners.json</code></li>
                  <li>リンクの詳細設定で「クエリを引き継ぐ」をオンにします。</li>
                  <li>ゲームからは <code>https://links.releasekit.example.com/AbCdEf1?locale=ja</code> のように、必ず言語を付けて読み込みます。</li>
                </ol>
                <p>作品を作り直したり、別の配信元に移したりしても、固定 URL のリンク先を差し替えるだけで済みます。仕様は <a href={`${ACCOUNT_ORIGIN}/docs/integrations/banner-public-json.md`}>バナーの公開 JSON 仕様</a> をご覧ください。</p>
                <h3>更新履歴（logset.arito）</h3>
                <ol>
                  <li>リンク先に、出力の公開 JSON の URL を登録します。<br /><code>https://logset.releasekit.example.com/o/{"{publicId}"}.json</code></li>
                  <li>チャンネルやプラットフォームで絞り込む場合は「クエリを引き継ぐ」をオンにします。</li>
                  <li>ゲームからは <code>https://links.releasekit.example.com/XyZ1234?channel=stable&amp;platform=windows</code> のように読み込みます。</li>
                </ol>
                <p>更新履歴の出力を削除して作り直すと公開 JSON の URL が変わりますが、固定 URL のリンク先を差し替えればビルドはそのまま使えます。仕様は <a href="https://logset.releasekit.example.com/docs/public-json.md">更新履歴の公開 JSON 仕様</a> をご覧ください。</p>
              </section>

              <section className="guide__section" aria-labelledby="code">
                <h2 id="code">コード例</h2>
                <h3>Unity（C#）</h3>
                <pre tabIndex={0} role="region" aria-label="Unity C# のコード例"><code>{`using System.Collections;
using UnityEngine;
using UnityEngine.Networking;

public class BannerLoader : MonoBehaviour
{
    // ビルドに埋め込む固定URL。リンク先はリンクの管理画面で差し替える
    const string BannerUrl = "https://links.releasekit.example.com/AbCdEf1";

    IEnumerator Start()
    {
        string url = BannerUrl + "?locale=" + UnityWebRequest.EscapeURL("ja");
        using (UnityWebRequest request = UnityWebRequest.Get(url))
        {
            request.SetRequestHeader("Accept", "application/json");
            request.timeout = 10;
            yield return request.SendWebRequest(); // 302 は自動で追う

            if (request.result == UnityWebRequest.Result.Success)
            {
                string json = request.downloadHandler.text; // リンク先（バナーの公開JSON）の本文
                // 表示し、次に失敗したときのために保存しておく
            }
            else if (request.responseCode == 429)
            {
                string retryAfter = request.GetResponseHeader("Retry-After"); // 秒
                // retryAfter 秒後にもう一度取得する
            }
            else
            {
                // 404・410・通信エラーなど。保存しておいた内容を使うか、表示しない
                Debug.LogWarning($"banner: {request.responseCode} {request.error}");
            }
        }
    }
}`}</code></pre>
                <h3>JavaScript（fetch）</h3>
                <pre tabIndex={0} role="region" aria-label="JavaScript fetch のコード例"><code>{`const BANNER_URL = "https://links.releasekit.example.com/AbCdEf1";

async function loadBanners(locale) {
  try {
    // 302 は自動で追う。credentials は既定のまま（include にしない）
    const response = await fetch(\`\${BANNER_URL}?locale=\${encodeURIComponent(locale)}\`, {
      headers: { Accept: "application/json" }, // 404・410・429・503 も JSON で受け取る
    });
    if (response.ok) return await response.json();
    if (response.status === 429) {
      const seconds = Number(response.headers.get("Retry-After") ?? "60");
      // seconds 秒後にもう一度取得する
    }
  } catch {
    // 通信エラーや CORS の失敗
  }
  return null; // 前回の内容を使うか、表示しない
}`}</code></pre>
              </section>

              <details id="automation" className="guide__details" open={automationOpen} onToggle={event => setAutomationOpen(event.currentTarget.open)}>
                <summary className="guide__details-summary">API・Remote MCP で自動化する（開発者向け）</summary>
                <div className="guide__details-body">
                  <p>リンクの作成やリンク先の差し替えは、アカウント管理の外部連携から行えます。リリースの CI で新しい更新履歴やストアページへリンク先を切り替える、といった使い方ができます。</p>
                  <ul>
                    <li>AI（Claude・Codex など）から：アカウント管理の <a href={`${ACCOUNT_ORIGIN}/app/account/integrations`}>「許可したアプリ」</a>の「AI と連携（Remote MCP）」を使用します。Remote MCP は <code>{ACCOUNT_ORIGIN}/mcp</code> です。</li>
                    <li>サーバー・CI から：アカウント管理でサークルを開き「API 連携」でサーバー間連携を作成します（API 連携を管理する権限が必要です）。API は <code>{ACCOUNT_ORIGIN}/integration/v1</code> です。</li>
                    <li>ツール：<code>li1_list_links</code>、<code>li1_create_link</code>、<code>li1_update_link</code>、<code>li1_update_link_memo</code>、<code>li1_update_link_work</code>、<code>li1_delete_link</code>。いずれも <code>circleId</code> が必要です。クエリの引き継ぎは <code>li1_create_link</code>・<code>li1_update_link</code> の <code>forwardQuery</code> で指定します。</li>
                  </ul>
                  <pre tabIndex={0} role="region" aria-label="curl によるリンク先差し替えのコマンド例"><code>{`# リンク先を差し替える（linkId は li1_list_links で確認する）
curl ${ACCOUNT_ORIGIN}/integration/v1/tools/call \\
  --request POST \\
  --header "Authorization: Bearer $ACCOUNT_ARITO_ACCESS_TOKEN" \\
  --header 'Content-Type: application/json' \\
  --data '{"name":"li1_update_link","input":{"circleId":"<サークルID>","linkId":"<リンクID>","destinationUrl":"https://logset.releasekit.example.com/o/<publicId>.json"}}'`}</code></pre>
                  <Notice tone="warning">シークレットキーやアクセストークンをゲームやアプリの本体に入れないでください。配布したファイルから取り出され、サークルの管理操作に使われるおそれがあります。ゲーム本体は固定 URL を読むだけにしてください。</Notice>
                  <p>トークンの取得手順は <a href={`${ACCOUNT_ORIGIN}/docs/integrations/setup.md`}>外部連携の手順</a>、リンクのツールの詳細は <a href="/docs/links/mcp-setup.md">リンクの MCP・API</a> をご覧ください。</p>
                </div>
              </details>
            </div>

            <aside className="guide-toc-rail" aria-label="このページの目次">
              <div className="guide-toc-rail__inner">
                <p className="guide-toc-rail__title">このページの目次</p>
                <nav className="guide__toc" aria-label="目次">
                  {tocList}
                </nav>
              </div>
            </aside>
          </div>
      </main>
    </div>
  );
}

export default EmbedGuidePage;
