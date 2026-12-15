import { Heading } from "@astryxdesign/core/Heading";
import { ArrowDown, ArrowRight, CheckCircle, Cube, Fingerprint, Question, ShieldCheck, UsersThree } from "@phosphor-icons/react";
import { getService, pageTitle } from "@service-arito/brand";
import { buttonClass, ServiceGlyph } from "@service-arito/ui";
import { useCallback, useLayoutEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { LANDING_SERVICES, LandingLayout, type LandingService } from "../../components/landing-layout";
import { LandingFaq } from "../../components/landing-faq";
import { LandingCallToAction, StoryPairBlock } from "../../components/landing-story-ui";
import { ServiceStoryDemo } from "../../components/service-demos";
import {
  CREATOR_SERVICES,
  ROOT_FAQ,
  ROOT_FOUNDATION_STORIES,
  serviceRegisterPath,
  type FoundationStory,
  type StoryStage,
} from "../../lib/creator-stories";

const FOUNDATION_ICONS: Record<FoundationStory["id"], ReactNode> = {
  "single-login": <Fingerprint size={20} aria-hidden="true" />,
  "work-scope": <Cube size={20} aria-hidden="true" />,
  "solo-to-circle": <UsersThree size={20} aria-hidden="true" />,
  "role-permissions": <ShieldCheck size={20} aria-hidden="true" />,
};

function RootStoryChapter<S extends LandingService>({
  service,
  chapterIndex,
}: {
  service: S;
  chapterIndex: number;
}) {
  const item = getService(service);
  const domain = CREATOR_SERVICES[service];
  const [activeStage, setActiveStage] = useState<StoryStage<S>>(domain.episodes[0].id);
  const [pinned, setPinned] = useState(false);

  const handleAutoAdvance = useCallback((next: StoryStage<S>) => {
    setActiveStage(next);
  }, []);

  const handleSelectStage = useCallback((next: StoryStage<S>) => {
    setPinned(true);
    setActiveStage(next);
  }, []);

  const currentEpisode = domain.episodes.find((ep) => ep.id === activeStage) ?? domain.episodes[0];
  const otherEpisodes = domain.episodes.filter((ep) => ep.id !== currentEpisode.id);

  return (
    <article id={`story-${service}`} className="lp-chapter" aria-labelledby={`chapter-title-${service}`}>
      <div className="lp-chapter__head">
        <div className="lp-chapter__identity">
          <span className="lp-episode__num">場面 {chapterIndex + 1}</span>
          <span className="lp-eyebrow__tag">{domain.phaseLabel}</span>
          <Heading level={3} id={`chapter-title-${service}`} className="lp-chapter__name">
            <Link to={`/${service}`}>
              <ServiceGlyph icon={item.icon} size={20} />
              <span>{item.name}</span>
            </Link>
          </Heading>
        </div>
        <Link className="more-link" to={`/${service}`}>
          {item.name}の活用ストーリー（全 3 話）
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>

      <div className="lp-chapter__grid">
        <div className="lp-chapter__story">
          <StoryPairBlock
            pain={currentEpisode.pain}
            resolution={currentEpisode.resolution}
            headingLevel={4}
          />

          <div className="lp-chapter__more">
            <span className="lp-chapter__more-label">{item.name}で解決できるほかの課題</span>
            <ul className="lp-chapter__more-list">
              {otherEpisodes.map((ep) => (
                <li key={ep.id}>
                  <Link to={`/${service}#episode-${ep.id}`}>
                    <span>{ep.pain.question}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="lp-chapter__cta">
            <Link className={buttonClass({ variant: "secondary", size: "sm" })} to={serviceRegisterPath(service)}>
              {item.name}を無料で試す
            </Link>
            <Link className={buttonClass({ variant: "ghost", size: "sm" })} to={`/${service}`}>
              導入手順と詳細を見る
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </div>

        <div className="lp-chapter__visual">
          <ServiceStoryDemo
            service={service}
            activeStage={activeStage}
            pinned={pinned}
            onAutoAdvance={handleAutoAdvance}
            onSelectStage={handleSelectStage}
          />
        </div>
      </div>
    </article>
  );
}

export function LandingPage() {
  useLayoutEffect(() => {
    document.title = pageTitle("account", "ゲーム公開後の運用をノーコードで解決");
    return () => {
      document.title = pageTitle("account");
    };
  }, []);

  return (
    <LandingLayout showServiceStrip>
      <section className="lp-hero" aria-labelledby="lp-title">
        <div className="lp-eyebrow">
          <span className="lp-eyebrow__tag">個人・少人数のゲーム制作向け</span>
          <span className="lp-eyebrow__tag">全機能無料・コード不要</span>
        </div>
        <Heading level={1} id="lp-title">
          ゲームを出したあとの「困った」を、
          <br />
          <span>作り直さずに解決する。</span>
        </Heading>
        <p className="lp-hero__lead">
          刷り終えた QR コードの飛び先変更、再ビルドなしのゲーム内セール告知、1 回書くだけの更新履歴ページ、発生場所つきのエラー自動収集まで。公開後の運用課題を 1 つのアカウントでまとめて解決できます。
        </p>
        <div className="lp-actions">
          <Link className={buttonClass({ variant: "primary", size: "lg" })} to="/register">
            無料で始める
            <ArrowRight size={18} aria-hidden="true" />
          </Link>
          <Link className={buttonClass({ variant: "secondary", size: "lg" })} to="/login">
            ログイン
          </Link>
        </div>

        <nav className="lp-jump" aria-label="いま困っている課題から探す">
          <p className="lp-jump__label">いま、これを課題に感じてない？</p>
          <ul className="lp-jump__list">
            {LANDING_SERVICES.map((id) => {
              const item = getService(id);
              const domain = CREATOR_SERVICES[id];
              return (
                <li key={id}>
                  <a href={`#story-${id}`} className="lp-jump__card">
                    <span className="lp-jump__pain">
                      <Question size={14} weight="bold" aria-hidden="true" />
                      <span>{domain.rootJumpLabel}</span>
                    </span>
                    <span className="lp-jump__solve">
                      <ServiceGlyph icon={item.icon} size={15} />
                      <span>{item.name}で解決できるよ！</span>
                      <ArrowDown size={14} aria-hidden="true" />
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
      </section>

      <section className="lp-section" aria-labelledby="lp-stories">
        <div className="lp-section__header">
          <Heading level={2} id="lp-stories" className="lp-section__title">
            作品を出したあと、こんな課題を感じていませんか？
          </Heading>
          <p className="lp-section__lead">
            告知・セール・アップデート・不具合対応の 4 つの場面ごとに、ゲームの作り直しや手作業を減らす仕組みを用意しています。
          </p>
        </div>

        <div className="lp-chapters">
          {LANDING_SERVICES.map((id, chapterIndex) => (
            <RootStoryChapter key={id} service={id} chapterIndex={chapterIndex} />
          ))}
        </div>
      </section>

      <section className="lp-section" aria-labelledby="lp-foundation">
        <div className="lp-section__header">
          <Heading level={2} id="lp-foundation" className="lp-section__title">
            複数作品の管理やサークル制作の「困った」もまとめて解決
          </Heading>
          <p className="lp-section__lead">
            必要な 1 ツールから始めて、作品やメンバーが増えても同じ管理画面のまま広げていけます。
          </p>
        </div>
        <ul className="lp-foundation-grid">
          {ROOT_FOUNDATION_STORIES.map((story) => (
            <li key={story.id} className="lp-foundation-card">
              <div className="lp-foundation-card__pain">
                <span className="lp-kicker lp-kicker--pain">
                  <Question size={14} weight="bold" aria-hidden="true" />
                  これを課題に感じてない？
                </span>
                <p>{story.pain}</p>
              </div>
              <div className="lp-foundation-card__solve">
                <span className="lp-icon lp-icon--quiet">{FOUNDATION_ICONS[story.id]}</span>
                <div>
                  <span className="lp-kicker lp-kicker--solve">
                    <CheckCircle size={14} weight="bold" aria-hidden="true" />
                    これで解決できるよ！
                  </span>
                  <Heading level={3}>{story.resolutionTitle}</Heading>
                  <p>{story.resolutionDetail}</p>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <LandingFaq items={ROOT_FAQ} />

      <LandingCallToAction title="まずは今困っている 1 つの課題から、無料で解決してみませんか。" />
    </LandingLayout>
  );
}
