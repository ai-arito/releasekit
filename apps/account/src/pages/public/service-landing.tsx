import { Heading } from "@astryxdesign/core/Heading";
import { ArrowRight, CheckCircle, EyeSlash, ShieldCheck, Trash, UserCheck } from "@phosphor-icons/react";
import { getService, pageTitle } from "@service-arito/brand";
import { buttonClass, ServiceGlyph } from "@service-arito/ui";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { LANDING_SERVICES, LandingLayout, type LandingService } from "../../components/landing-layout";
import { LandingFaq, LandingFaqList } from "../../components/landing-faq";
import { LandingCallToAction, LpTabs, StoryPairBlock } from "../../components/landing-story-ui";
import { ServiceStoryDemo, useReducedMotion } from "../../components/service-demos";
import {
  CREATOR_SERVICES,
  flagshipEpisode,
  resolveStoryStage,
  serviceLoginPath,
  serviceRegisterPath,
  SHARED_SERVICE_FAQ,
  type DeveloperCodeSnippet,
  type DeveloperSpec,
  type NocodeStep,
  type PrivacyGuaranteeIcon,
  type StoryStage,
} from "../../lib/creator-stories";

const PRIVACY_ICONS: Record<PrivacyGuaranteeIcon, ReactNode> = {
  redact: <EyeSlash size={20} aria-hidden="true" />,
  nosave: <ShieldCheck size={20} aria-hidden="true" />,
  pause: <UserCheck size={20} aria-hidden="true" />,
  purge: <Trash size={20} aria-hidden="true" />,
};

export function ServiceLandingPage({ service }: { service: LandingService }) {
  return <ServiceLandingContent key={service} service={service} />;
}

function ServiceLandingContent<S extends LandingService>({ service }: { service: S }) {
  const item = getService(service);
  const domain = CREATOR_SERVICES[service];
  const others = LANDING_SERVICES.filter((id) => id !== service);
  const location = useLocation();
  const reducedMotion = useReducedMotion();
  const demoRef = useRef<HTMLDivElement>(null);
  const heroDemoPrefix = useId();

  const initial = resolveStoryStage(service, location.hash);
  const [activeStage, setActiveStage] = useState<StoryStage<S>>(initial.stage);
  const [pinned, setPinned] = useState<boolean>(initial.fromHash);

  useLayoutEffect(() => {
    document.title = pageTitle("account", `${item.name}（${domain.titleSummary}）`);
    return () => {
      document.title = pageTitle("account");
    };
  }, [domain.titleSummary, item.name]);

  useEffect(() => {
    if (!location.hash.startsWith("#episode-")) return;
    const resolved = resolveStoryStage(service, location.hash);
    if (!resolved.fromHash) return;
    setActiveStage(resolved.stage);
    setPinned(true);
    const target = document.getElementById(`episode-${resolved.stage}`);
    if (target) {
      target.scrollIntoView({ behavior: "auto", block: "start" });
      target.focus({ preventScroll: true });
    }
  }, [location.hash, service]);

  const handleAutoAdvance = useCallback((next: StoryStage<S>) => {
    setActiveStage(next);
  }, []);

  const handleDemoSelect = useCallback((next: StoryStage<S>) => {
    setPinned(true);
    setActiveStage(next);
    if (window.location.hash) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }, []);

  function handleCardPreview(next: StoryStage<S>) {
    setPinned(true);
    setActiveStage(next);
    if (window.location.hash) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    demoRef.current?.scrollIntoView({
      behavior: reducedMotion ? "auto" : "smooth",
      block: "nearest",
    });
    const tabButton = document.getElementById(`${heroDemoPrefix}-${next}-tab`);
    tabButton?.focus({ preventScroll: true });
  }

  return (
    <LandingLayout showServiceStrip>
      <section className="lp-hero lp-hero--split" aria-labelledby="lp-title">
        <div className="lp-hero__copy">
          <div className="lp-eyebrow">
            <span className="lp-eyebrow__service">
              <ServiceGlyph icon={item.icon} size={16} />
              <b>{item.name}</b>
            </span>
            <span className="lp-eyebrow__tag">{domain.phaseLabel}</span>
            <span className="lp-eyebrow__tag">無料・コード不要</span>
          </div>
          <p className="lp-hero__pain">{domain.hero.painPrompt}</p>
          <Heading level={1} id="lp-title">
            {domain.hero.headlineTop}
            <br />
            <span>{domain.hero.headlineSub}</span>
          </Heading>
          <p className="lp-hero__lead">{domain.hero.lead}</p>
          <div className="lp-actions">
            <Link className={buttonClass({ variant: "primary", size: "lg" })} to={serviceRegisterPath(service)}>
              無料で{item.name}を始める
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <Link className={buttonClass({ variant: "secondary", size: "lg" })} to={serviceLoginPath(service)}>
              {item.name}管理画面を開く
            </Link>
          </div>
        </div>
        <div className="lp-hero__visual" ref={demoRef}>
          <ServiceStoryDemo
            service={service}
            activeStage={activeStage}
            pinned={pinned}
            panelIdPrefix={heroDemoPrefix}
            onAutoAdvance={handleAutoAdvance}
            onSelectStage={handleDemoSelect}
          />
        </div>
      </section>

      <section className="lp-section" aria-labelledby="lp-stories">
        <div className="lp-section__header">
          <Heading level={2} id="lp-stories" className="lp-section__title">
            公開後の運用、こんな課題を感じていませんか？
          </Heading>
          <p className="lp-section__lead">
            {item.name}が解決する 3 つの具体的な制作・運用ストーリーです。
          </p>
        </div>

        <ol className="lp-episodes">
          {domain.episodes.map((episode, index) => {
            const isCurrent = episode.id === activeStage;
            return (
              <li
                key={episode.id}
                id={`episode-${episode.id}`}
                tabIndex={-1}
                className={`lp-episode${isCurrent ? " is-active" : ""}`}
              >
                <div className="lp-episode__head">
                  <div className="lp-episode__meta">
                    <span className="lp-episode__num">場面 {index + 1}</span>
                    <span className="lp-episode__moment">{episode.pain.moment}</span>
                  </div>
                  {isCurrent ? (
                    <span className="lp-episode__current">プレビュー表示中</span>
                  ) : (
                    <button
                      type="button"
                      className="lp-episode__preview"
                      onClick={() => handleCardPreview(episode.id)}
                    >
                      上のプレビューで表示
                    </button>
                  )}
                </div>
                <StoryPairBlock pain={episode.pain} resolution={episode.resolution} headingLevel={3} />
              </li>
            );
          })}
        </ol>
      </section>

      {domain.privacyGuarantees && (
        <section className="lp-section" aria-labelledby="lp-privacy">
          <div className="lp-section__header">
            <Heading level={2} id="lp-privacy" className="lp-section__title">
              集める情報とプライバシー保護
            </Heading>
            <p className="lp-section__lead">
              プレイヤーに安心して遊んでもらえるよう、送信前の自動マスクと最小限のデータ収集を徹底しています。
            </p>
          </div>
          <ul className="lp-features">
            {domain.privacyGuarantees.map((point) => (
              <li key={point.title}>
                <span className="lp-icon lp-icon--quiet">{PRIVACY_ICONS[point.icon]}</span>
                <div>
                  <Heading level={3}>{point.title}</Heading>
                  <p>{point.detail}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ServiceGuideSection steps={domain.nocodeSteps} developer={domain.developerSpec} />

      <LandingFaq items={[...domain.faq, ...SHARED_SERVICE_FAQ]} />

      <section className="lp-section" aria-labelledby="lp-others">
        <div className="lp-section__header">
          <Heading level={2} id="lp-others" className="lp-section__title">
            公開後のほかの課題も、同じアカウントで解決できます
          </Heading>
          <p className="lp-section__lead">
            作品を選ぶだけで、4 つのサービスを 1 回のログインで行き来できます。
          </p>
        </div>
        <SiblingStoryCards services={others} />
      </section>

      <LandingCallToAction
        title={domain.ctaTitle}
        registerTo={serviceRegisterPath(service)}
        loginTo={serviceLoginPath(service)}
        primaryLabel={`無料で${item.name}を始める`}
      />
    </LandingLayout>
  );
}

function ServiceGuideSection({
  steps,
  developer,
}: {
  steps: readonly NocodeStep[];
  developer: DeveloperSpec;
}) {
  const [audience, setAudience] = useState<"nocode" | "developer">("nocode");
  const baseId = useId();
  const nocodePanelId = `${baseId}-nocode`;
  const devPanelId = `${baseId}-developer`;

  return (
    <section className="lp-section" aria-labelledby="lp-guide">
      <div className="lp-guide__head">
        <Heading level={2} id="lp-guide" className="lp-section__title">
          {audience === "developer" ? "開発者向けの連携仕様" : "導入はノーコードの 3 ステップ"}
        </Heading>
        <LpTabs
          label="導入方法の切り替え"
          value={audience}
          onChange={(value) => setAudience(value === "developer" ? "developer" : "nocode")}
          options={[
            { id: "nocode", label: "そのまま使う（ノーコード）", panelId: nocodePanelId },
            { id: "developer", label: "開発者向け", panelId: devPanelId },
          ]}
        />
      </div>

      <div
        id={nocodePanelId}
        role="tabpanel"
        aria-labelledby={`${nocodePanelId}-tab`}
        hidden={audience !== "nocode"}
        className="lp-guide__panel"
      >
        <ol className="lp-start">
          {steps.map((step, index) => (
            <li key={step.title}>
              <span className="lp-start__number">{index + 1}</span>
              <Heading level={3}>{step.title}</Heading>
              <p>{step.detail}</p>
              {step.subitems && (
                <ul className="lp-guide__sublist">
                  {step.subitems.map((sub) => <li key={sub}>{sub}</li>)}
                </ul>
              )}
              {step.guideLink && (
                <Link className="more-link lp-guide__link" to={step.guideLink.to}>
                  {step.guideLink.label}
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              )}
            </li>
          ))}
        </ol>
      </div>

      <div
        id={devPanelId}
        role="tabpanel"
        aria-labelledby={`${devPanelId}-tab`}
        hidden={audience !== "developer"}
        className="lp-guide__panel"
      >
        {audience === "developer" && (
          <div className={developer.snippets ? "lp-integration" : "lp-integration lp-integration--single"}>
            <div className="lp-integration__copy">
              <p className="lp-integration__lead">{developer.lead}</p>
              <ul>
                {developer.specs.map((note) => <li key={note}>{note}</li>)}
              </ul>
              <div className="lp-integration__links">
                {developer.docs.map((doc) => (
                  <Link key={doc.to} className="more-link" to={doc.to}>
                    {doc.label}
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                ))}
              </div>
              {developer.faq && developer.faq.length > 0 && (
                <div className="lp-integration__faq">
                  <LandingFaqList items={developer.faq} />
                </div>
              )}
            </div>
            {developer.snippets && <CodeTabs snippets={developer.snippets} />}
          </div>
        )}
      </div>
    </section>
  );
}

function CodeTabs({ snippets }: { snippets: readonly DeveloperCodeSnippet[] }) {
  const [selected, setSelected] = useState(snippets[0]!.id);
  const baseId = useId();
  const active = snippets.find((snippet) => snippet.id === selected) ?? snippets[0]!;

  return (
    <div className="lp-code">
      <LpTabs
        label="サンプルコードの言語"
        value={active.id}
        onChange={setSelected}
        options={snippets.map((snippet) => ({
          id: snippet.id,
          label: snippet.label,
          panelId: `${baseId}-${snippet.id}`,
        }))}
      />
      {snippets.map((snippet) => (
        <pre
          key={snippet.id}
          id={`${baseId}-${snippet.id}`}
          className="lp-integration__code"
          role="tabpanel"
          aria-labelledby={`${baseId}-${snippet.id}-tab`}
          hidden={snippet.id !== active.id}
          tabIndex={0}
        >
          <code>{snippet.code}</code>
        </pre>
      ))}
    </div>
  );
}

function SiblingStoryCards({ services }: { services: readonly LandingService[] }) {
  return (
    <ul className="lp-siblings">
      {services.map((id) => {
        const item = getService(id);
        const domain = CREATOR_SERVICES[id];
        const flagship = flagshipEpisode(id);
        return (
          <li key={id}>
            <Link to={`/${id}`} className="lp-sibling">
              <div className="lp-sibling__head">
                <span className="lp-sibling__name">
                  <ServiceGlyph icon={item.icon} size={18} />
                  {item.name}
                </span>
                <span className="lp-sibling__phase">{domain.phaseLabel}</span>
              </div>
              <div className="lp-sibling__story">
                <p className="lp-sibling__pain">
                  <span className="lp-sibling__tag">これを課題に感じてない？</span>
                  <b>{flagship.pain.question}</b>
                </p>
                <p className="lp-sibling__solve">
                  <span className="lp-sibling__tag lp-sibling__tag--solve">
                    <CheckCircle size={13} weight="bold" aria-hidden="true" />
                    これで解決できるよ！
                  </span>
                  <span>{flagship.resolution.answer}</span>
                </p>
              </div>
              <span className="lp-sibling__more">
                {item.name}のストーリーを見る
                <ArrowRight size={14} aria-hidden="true" />
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
