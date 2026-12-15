import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink } from '../../components/ui';
import { Surface } from '@service-arito/ui';
import { ChatCircleText, EnvelopeSimple, ArrowSquareOut } from "@phosphor-icons/react";

import { useEffect, useRef, useState } from "react";
import { Outlet, useLocation, useSearchParams } from "react-router-dom";
import { getService } from "@service-arito/brand";
import type { UnifiedServiceId } from "@service-arito/brand/contracts";
import { Button, LoadErrorScreen, OutsideLayout, PageHeading, ServiceGlyph } from "@service-arito/ui";
import { AccountProvider } from "../../context/account-context";
import { AppShell } from "../../layouts/app-shell";
import { api, ApiClientError } from "../../lib/api";
import { useFeedback } from "../../components/feedback-button";
import { Field, LoadingScreen, Notice, Select } from "../../components/ui";

const services = ["account", "li1", "banner", "logset", "clip"] as const;
const gettingStartedSteps: readonly { title: string; detail: string }[] = [
  {
    title: "1. サークルと作品を用意する",
    detail: "作品を作成すると既定の言語「日本語」が自動で設定されます。個人制作でもそのまま1作品から始められます。",
  },
  {
    title: "2. 使いたいサービスを選ぶ",
    detail: "ReleaseKit のリンク・バナー・更新履歴・エラー監視から必要なものだけ使えます。",
  },
  {
    title: "3. 共同制作メンバーを招待する（任意）",
    detail: "「メンバー」から招待リンクやメールで追加し、「バナー担当」「テスター（エラー閲覧）」などの権限グループを割り当てられます。",
  },
];
const faq: { service: UnifiedServiceId; question: string; answer: string }[] = [
  { service: "account", question: "ログインはどのくらい保たれますか？", answer: "最後に使ってから30日間有効です。リンク・バナー・更新履歴・エラー監視を使っても延長されます。使い続けていても、ログインから180日たつともう一度ログインが必要です。" },
  { service: "account", question: "ほかのサービスでも同じサークル・作品が選ばれているのはなぜですか？", answer: "作業対象（サークルと作品）はすべてのサービスで共有されます。どのサービスで切り替えても、次に開いたサービスに引き継がれます。" },
  { service: "li1", question: "リンク先を変えると、固定URLも変わりますか？", answer: "変わりません。links.releasekit.example.com/コード のまま、転送先だけが変わります。変更から通常1分ほどは、以前の転送先が返ることがあります。" },
  { service: "li1", question: "「運営者が停止中」と表示されたリンクは？", answer: "リンク先が利用規約の禁止事項にあたるため、運営者が転送を止めています。編集しても再開しません。support@releasekit.app へお問い合わせください。" },
  { service: "banner", question: "保存したバナーがゲームや配信に反映されるまでの時間は？", answer: "保存したときに配信のキャッシュを消すため、通常はすぐに反映されます。ブラウザーには最大60秒キャッシュされます。" },
  { service: "banner", question: "点線の枠の言語は何ですか？", answer: "その言語では、作品の基準言語と同じ画像と遷移先を表示します。" },
  { service: "logset", question: "公開予約した更新履歴はいつ公開されますか？", answer: "公開日時を過ぎた最初の取得で公開ページおよび公開 JSON に含まれます。それまでは管理画面に「公開予約」と表示されます。" },
  { service: "clip", question: "エラー監視で集められるエラーは何ですか？", answer: "RPGツクール MZ/MV やティラノスクリプト向けの公式プラグインを導入した作品で発生したスクリプトエラーを自動で収集・集約します。プレイヤーが報告フォームを入力する必要はありません。" },
];
const developerGuides = [
  ["API 連携・MCP", "/docs/integrations"],
  ["バナーの公開 JSON", "https://banner.releasekit.example.com/docs/public-json.md"],
  ["更新履歴の公開 JSON", "https://logset.releasekit.example.com/docs/public-json.md"],
] as const;
export function SupportPage() {
  const [search, setSearch] = useSearchParams();
  const from = search.get("from");
  const location = useLocation();
  const contactRef = useRef<HTMLElement>(null);
  const invalid = search.getAll("from").length > 1 || (from !== null && !(services as readonly string[]).includes(from));
  const filter = from ?? "all";
  const feedback = useFeedback(null);
  useEffect(() => { if (location.hash === "#contact") contactRef.current?.scrollIntoView({ block: "nearest" }); }, [location.hash]);
  if (invalid) return <><PageHeading title="サポート" /><Notice announce tone="danger" actions={<ActionLink variant={"secondary"} size={"sm"} to="/app/support?from=account" replace>アカウントのサポート</ActionLink>}>サービスを選び直してください。</Notice></>;
  return <><PageHeading title="サポート" />
    <section className="section" aria-labelledby="support-guide-title">
      <div className="section__head"><Heading level={2} id="support-guide-title">はじめての方へ（導入ガイド）</Heading></div>
      <Surface padding={0} className="panel panel--clip">
        {gettingStartedSteps.map((step) => (
          <div key={step.title} className="row row--stack">
            <div className="row__main">
              <Text as="span" type="body"><span className="row__title">{step.title}</span></Text>
              <Text as="span" type="supporting"><span className="row__sub">{step.detail}</span></Text>
            </div>
          </div>
        ))}
      </Surface>
    </section>
    <div className="support-columns">
      <section className="section" aria-label="よくある質問">
        <div className="support-filter"><Field label="サービス"><Select label="サービス" value={filter} onChange={value => setSearch(value === "all" ? {} : { from: value }, { replace: true })}><option value="all">すべて</option>{services.map(id => <option key={id} value={id}>{getService(id).name}</option>)}</Select></Field></div>
        <Surface padding={0} className="panel panel--clip support-faq">{faq.filter(f => filter === "all" || f.service === filter).map(f => <article key={f.question}>
          <span className="support-faq__service"><ServiceGlyph icon={getService(f.service).icon} size={16} />{getService(f.service).name}</span>
          <Heading level={2}>{f.question}</Heading>
          <p>{f.answer}</p>
        </article>)}</Surface>
      </section>
      <aside ref={contactRef} className="support-contact" aria-label="お問い合わせ">
        <Surface padding={0} className="panel" aria-labelledby="support-contact-title">
          <div className="panel__head"><Heading level={2} id="support-contact-title">お問い合わせ</Heading></div>
          <div className="panel__body support-contact__actions">
            <ActionLink variant={"secondary"} block={true} start href="mailto:support@releasekit.app"><EnvelopeSimple size={16} aria-hidden="true" />support@releasekit.app</ActionLink>
            {feedback.show && <Button block start onClick={feedback.show}><ChatCircleText size={16} aria-hidden="true" />不具合の報告・ご意見</Button>}
          </div>
        </Surface>
        <section className="section" aria-labelledby="support-dev-docs-title">
          <details className="disclosure">
            <summary id="support-dev-docs-title">開発者向けドキュメント（API・MCP・公開 JSON）</summary>
            <Surface padding={0} className="panel panel--clip" style={{ marginTop: "var(--space-2)" }}>
              {developerGuides.map(([label, href]) => <a key={href} className="row" href={href} target="_blank" rel="noreferrer"><span className="row__main"><Text as="span" type="body"><span className="row__title">{label}</span></Text></span><ArrowSquareOut size={16} className="row__caret" aria-hidden="true" /></a>)}
            </Surface>
          </details>
        </section>
        <nav className="legal" aria-label="規約"><a href="/terms">利用規約</a><a href="/privacy">プライバシーポリシー</a></nav>
      </aside>
    </div>{feedback.dialog}
  </>;
}
export function SupportEntry() {
  const [state, setState] = useState<"loading" | "signed-in" | "public" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController(); setState("loading");
    void api("/account/me", { signal: abort.signal }).then(() => setState("signed-in")).catch(error => {
      if (!abort.signal.aborted) setState(error instanceof ApiClientError && error.status === 401 ? "public" : "failed");
    });
    return () => abort.abort();
  }, [attempt]);
  if (state === "loading") return <LoadingScreen label="サポートを読み込んでいます" />;
  if (state === "failed") return <LoadErrorScreen service="account" termsHref="/terms" privacyHref="/privacy" supportHref="mailto:support@releasekit.app" onPrimary={() => setAttempt(n => n + 1)} />;
  return state === "signed-in" ? <AccountProvider><AppShell /></AccountProvider> : <OutsideLayout service="account" termsHref="/terms" privacyHref="/privacy"><div className="public-support"><Outlet /></div></OutsideLayout>;
}
