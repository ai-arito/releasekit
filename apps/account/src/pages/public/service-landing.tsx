import "../../styles/landing.css";
import { Heading } from "@astryxdesign/core/Heading";
import { ArrowRight, EyeSlash, ShieldCheck, Trash, UserCheck } from "@phosphor-icons/react";
import { getService, pageTitle } from "@service-arito/brand";
import { buttonClass, ServiceGlyph } from "@service-arito/ui";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { LANDING_SERVICES, LandingLayout, type LandingService } from "../../components/landing-layout";
import { serviceLoginPath, serviceRegisterPath } from "../../lib/landing-routes";
import { LandingFaq } from "../../components/landing-faq";
import { LandingCallToAction, StoryPairBlock } from "../../components/landing-story-ui";
import { ServiceStoryDemo, useReducedMotion } from "../../components/service-demos";
import {
  CREATOR_SERVICES,
  flagshipEpisode,
  resolveStoryStage,
  SHARED_SERVICE_FAQ,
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
          </div>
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
            {item.name}の使い方
          </Heading>
        </div>

        <ol className="lp-episodes">
          {domain.episodes.map((episode) => {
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

      <ServiceGuideSection steps={domain.nocodeSteps} />

      <LandingFaq items={[...domain.faq, ...SHARED_SERVICE_FAQ]} />

      <section className="lp-section" aria-labelledby="lp-others">
        <div className="lp-section__header">
          <Heading level={2} id="lp-others" className="lp-section__title">
            同じ作品で使える機能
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
}: {
  steps: readonly NocodeStep[];
}) {
  return (
    <section className="lp-section" aria-labelledby="lp-guide">
      <div className="lp-guide__head">
        <Heading level={2} id="lp-guide" className="lp-section__title">
          導入はノーコードの 3 ステップ
        </Heading>
      </div>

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
    </section>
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
                <p className="lp-sibling__solve">
                  <span>{flagship.resolution.answer}</span>
                </p>
              </div>
              <span className="lp-sibling__more">
                {item.name}の使い方を見る
                <ArrowRight size={14} aria-hidden="true" />
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
