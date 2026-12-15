import { ArrowDown, ArrowRight, Bug, CalendarCheck, CheckCircle, Cube, EyeSlash, Globe, LinkSimple, QrCode, ShareNetwork, ShieldCheck, Sparkle, Stack } from "@phosphor-icons/react";
import { StatusDot } from "@service-arito/ui";
import { useEffect, useId, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { CREATOR_SERVICES, type CreatorEpisode, type LandingService, type StoryStage } from "../lib/creator-stories";
import { LpTabs } from "./landing-story-ui";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" && window.matchMedia(REDUCED_MOTION_QUERY).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(REDUCED_MOTION_QUERY);
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled demo stage: ${String(value)}`);
}

type StageControlProps<S extends LandingService> = {
  service: S;
  activeStage?: StoryStage<S>;
  pinned?: boolean;
  panelIdPrefix?: string;
  onSelectStage?: (stage: StoryStage<S>) => void;
  onAutoAdvance?: (stage: StoryStage<S>) => void;
};

function useDemoStage<S extends LandingService>({
  service,
  activeStage,
  pinned = false,
  pausedByUser,
  inViewport,
  onSelectStage,
  onAutoAdvance,
}: StageControlProps<S> & {
  pausedByUser: boolean;
  inViewport: boolean;
}): {
  stage: StoryStage<S>;
  episodes: readonly CreatorEpisode<StoryStage<S>>[];
  selectStage: (next: StoryStage<S>) => void;
} {
  const episodes = CREATOR_SERVICES[service].episodes;
  const reduced = useReducedMotion();
  const [internalStage, setInternalStage] = useState<StoryStage<S>>(episodes[0].id);
  const [internalPinned, setInternalPinned] = useState(false);

  const currentStage = activeStage ?? internalStage;
  const isPinned = activeStage !== undefined ? pinned : internalPinned;

  useEffect(() => {
    if (reduced || isPinned || pausedByUser || !inViewport) return;
    const timer = window.setInterval(() => {
      const index = episodes.findIndex((ep) => ep.id === currentStage);
      const next = episodes[(index + 1) % episodes.length]!.id;
      if (onAutoAdvance) onAutoAdvance(next);
      else setInternalStage(next);
    }, 3800);
    return () => window.clearInterval(timer);
  }, [currentStage, episodes, inViewport, isPinned, onAutoAdvance, pausedByUser, reduced]);

  function selectStage(next: StoryStage<S>) {
    if (onSelectStage) {
      onSelectStage(next);
    } else {
      setInternalPinned(true);
      setInternalStage(next);
    }
  }

  return { stage: currentStage, episodes, selectStage };
}

function renderLi1Stage(stage: StoryStage<"li1">): ReactNode {
  switch (stage) {
    case "qr-swap":
      return (
        <div className="demo-stack">
          <ul className="demo-li1__places">
            <li><QrCode size={15} aria-hidden="true" />刷り終えたチラシ QR</li>
            <li><ShareNetwork size={15} aria-hidden="true" />拡散済み SNS 投稿</li>
            <li><Cube size={15} aria-hidden="true" />同人誌の奥付</li>
          </ul>
          <div className="demo-li1__url">
            <LinkSimple size={17} aria-hidden="true" />
            <b>links.releasekit.example.com/k3Rt9Qa</b>
            <span className="demo-chip">URL・QR はそのまま</span>
          </div>
          <ArrowDown className="demo-li1__arrow" size={18} aria-hidden="true" />
          <div className="demo-card-list">
            <div className="demo-kv demo-kv--muted">
              <span className="demo-chip demo-chip--wait">入稿時</span>
              <code>teaser.example.com/hoshi</code>
            </div>
            <div className="demo-kv demo-kv--active">
              <span className="demo-chip"><StatusDot state="ok" size="sm" />公開後に差替</span>
              <code>booth.example.com/items/2048</code>
            </div>
          </div>
        </div>
      );
    case "schedule":
      return (
        <div className="demo-stack">
          <div className="demo-li1__url">
            <CalendarCheck size={17} aria-hidden="true" />
            <b>links.releasekit.example.com/k3Rt9Qa</b>
            <span className="demo-chip">切替・戻し予約済み</span>
          </div>
          <ol className="demo-timeline">
            <li>
              <span className="demo-timeline__time">現在</span>
              <div className="demo-timeline__main">
                <b>通常配布ページ</b>
                <code>booth.example.com/items/2048</code>
              </div>
              <span className="demo-chip"><StatusDot state="ok" size="sm" />転送中</span>
            </li>
            <li className="is-highlight">
              <span className="demo-timeline__time">8/01 00:00</span>
              <div className="demo-timeline__main">
                <b>セール特設へ自動切替</b>
                <code>store.example.com/summer-sale</code>
              </div>
              <span className="demo-chip"><StatusDot state="scheduled" size="sm" />予約</span>
            </li>
            <li>
              <span className="demo-timeline__time">8/31 23:59</span>
              <div className="demo-timeline__main">
                <b>元の配布ページへ自動で戻す</b>
                <code>booth.example.com/items/2048</code>
              </div>
              <span className="demo-chip demo-chip--wait">自動復元</span>
            </li>
          </ol>
        </div>
      );
    case "inventory":
      return (
        <div className="demo-stack">
          <div className="demo-panel-head">
            <span>作品: 星の庭（設置メモで整理）</span>
            <span className="demo-chip">3 件</span>
          </div>
          <ul className="demo-card-list">
            <li className="demo-kv demo-kv--active">
              <div className="demo-kv__col">
                <b>夏コミチラシ QR</b>
                <code>links.releasekit.example.com/k3Rt9Qa → booth.../2048</code>
              </div>
              <span className="demo-chip"><StatusDot state="ok" size="sm" />稼働中</span>
            </li>
            <li className="demo-kv">
              <div className="demo-kv__col">
                <b>ゲーム内「攻略ヒント」</b>
                <code>links.releasekit.example.com/m8Wp2Xz → wiki.../guide</code>
              </div>
              <span className="demo-chip"><StatusDot state="ok" size="sm" />稼働中</span>
            </li>
            <li className="demo-kv demo-kv--muted">
              <div className="demo-kv__col">
                <b>先行体験版 DL（受付終了）</b>
                <code>links.releasekit.example.com/t4Nv7Lc · 履歴から復元可</code>
              </div>
              <span className="demo-chip demo-chip--wait"><StatusDot state="paused" size="sm" />一時停止</span>
            </li>
          </ul>
        </div>
      );
    default:
      return assertNever(stage);
  }
}

function renderBannerStage(stage: StoryStage<"banner">): ReactNode {
  switch (stage) {
    case "sale-window":
      return (
        <div className="demo-banner-grid">
          <div className="demo-banner__device">
            <div className="demo-banner__status"><span>タイトル画面</span><span className="demo-chip">更新不要</span></div>
            <div className="demo-banner__slot demo-art--primary">
              <span className="demo-banner__tag">8/01 - 8/31</span>
              <b>夏のセール 50% OFF</b>
            </div>
            <div className="demo-banner__menu"><span /><span /><span /></div>
          </div>
          <ul className="demo-banner__list">
            <li className="is-active">
              <span className="demo-banner__thumb demo-art--primary" />
              <span className="demo-banner__meta">
                <b>夏のセール 50% OFF</b>
                <small>8/01 00:00 〜 8/31 23:59（自動終了）</small>
              </span>
              <span className="demo-chip"><StatusDot state="ok" size="sm" />配信中</span>
            </li>
            <li>
              <span className="demo-banner__thumb demo-art--secondary" />
              <span className="demo-banner__meta">
                <b>公式サントラ BOOTH 頒布中</b>
                <small>常時表示 · 優先度 20</small>
              </span>
              <span className="demo-chip">待機</span>
            </li>
            <li className="is-idle">
              <span className="demo-banner__thumb demo-art--muted" />
              <span className="demo-banner__meta">
                <b>秋のイベント出展告知</b>
                <small>9/20 10:00 から自動開始</small>
              </span>
              <span className="demo-chip demo-chip--wait">予約</span>
            </li>
          </ul>
        </div>
      );
    case "circle-broadcast":
      return (
        <div className="demo-stack">
          <div className="demo-kv demo-kv--active">
            <span className="demo-banner__thumb demo-art--secondary" />
            <div className="demo-kv__col">
              <b>サークル共通バナー: 新作『星の庭』配信開始</b>
              <small>1 件登録するだけで、公開済みの過去作すべてに同時表示</small>
            </div>
            <span className="demo-chip"><StatusDot state="ok" size="sm" />一括配信</span>
          </div>
          <div className="demo-broadcast-targets">
            <div className="demo-broadcast-card">
              <span className="demo-logset__caption">2023 年公開『月影の塔』</span>
              <div className="demo-banner__slot demo-banner__slot--compact demo-art--secondary">
                <b>新作『星の庭』配信開始</b>
              </div>
            </div>
            <div className="demo-broadcast-card">
              <span className="demo-logset__caption">2024 年公開『風の標』</span>
              <div className="demo-banner__slot demo-banner__slot--compact demo-art--secondary">
                <b>新作『星の庭』配信開始</b>
              </div>
            </div>
          </div>
        </div>
      );
    case "locale-switch":
      return (
        <div className="demo-stack">
          <div className="demo-panel-head">
            <span>1 つのバナー枠に言語別画像を登録（最大 20 言語）</span>
            <span className="demo-chip"><Globe size={13} aria-hidden="true" />自動出し分け</span>
          </div>
          <div className="demo-broadcast-targets">
            <div className="demo-broadcast-card">
              <div className="demo-banner__status"><span>日本語環境</span><span className="demo-chip">ja（基準）</span></div>
              <div className="demo-banner__slot demo-banner__slot--compact demo-art--primary">
                <b>夏のセール 50% OFF 開催中</b>
              </div>
            </div>
            <div className="demo-broadcast-card">
              <div className="demo-banner__status"><span>英語環境</span><span className="demo-chip">en</span></div>
              <div className="demo-banner__slot demo-banner__slot--compact demo-art--primary">
                <b>Summer Sale 50% OFF Now Live</b>
              </div>
            </div>
          </div>
          <div className="demo-kv demo-kv--muted">
            <span>未登録の言語で起動した端末には、基準言語（ja）のバナーを自動表示</span>
          </div>
        </div>
      );
    default:
      return assertNever(stage);
  }
}

function renderLogsetStage(stage: StoryStage<"logset">): ReactNode {
  switch (stage) {
    case "single-url":
      return (
        <div className="demo-logset-grid">
          <div className="demo-logset__editor">
            <span className="demo-logset__caption">1 回書いて公開</span>
            <div className="demo-logset__row is-active">
              <b>v1.2.1</b>
              <span>進行不能バグを修正</span>
              <span className="demo-chip"><StatusDot state="ok" size="sm" />公開</span>
            </div>
            <div className="demo-logset__destinations">
              <span className="demo-logset__caption">URL を 1 回貼っておくだけ</span>
              <div className="demo-pill-row">
                <span className="demo-chip">BOOTH</span>
                <span className="demo-chip">ふりーむ</span>
                <span className="demo-chip">SNS</span>
                <span className="demo-chip">ゲーム内メニュー</span>
              </div>
            </div>
          </div>
          <div className="demo-logset__game">
            <div className="demo-logset__head"><span>公開ページ</span><span className="demo-chip">PC・スマホ対応</span></div>
            <ul>
              <li className="is-new">
                <b>v1.2.1 · 09/12</b>
                <span>第 3 章のイベント後に進めなくなる不具合を修正しました</span>
              </li>
              <li>
                <b>v1.2.0 · 09/01</b>
                <span>クリア後ギャラリー機能を追加しました</span>
              </li>
            </ul>
          </div>
        </div>
      );
    case "draft-schedule":
      return (
        <div className="demo-logset-grid">
          <div className="demo-logset__editor">
            <span className="demo-logset__caption">制作者の管理画面</span>
            <div className="demo-logset__row">
              <b>v1.3.1</b>
              <span>修正メモを追記中</span>
              <span className="demo-chip demo-chip--wait">下書き</span>
            </div>
            <div className="demo-logset__row is-active">
              <b>v1.3.0</b>
              <span>10/01 12:00</span>
              <span className="demo-chip"><StatusDot state="scheduled" size="sm" />予約</span>
            </div>
            <div className="demo-logset__row">
              <b>v1.2.1</b>
              <span>09/12</span>
              <span className="demo-chip"><StatusDot state="ok" size="sm" />公開中</span>
            </div>
          </div>
          <div className="demo-logset__game">
            <div className="demo-logset__head"><span>現在の公開ページ</span><span className="demo-chip">公開前は非表示</span></div>
            <ul>
              <li>
                <b>v1.2.1 · 09/12</b>
                <span>第 3 章で進めなくなる不具合を修正しました</span>
              </li>
              <li>
                <b>v1.2.0 · 09/01</b>
                <span>クリア後ギャラリー機能を追加しました</span>
              </li>
            </ul>
          </div>
        </div>
      );
    case "multilang":
      return (
        <div className="demo-stack">
          <div className="demo-panel-head">
            <span>URL は 1 本のまま、読者が言語を切り替え（最大 20 言語）</span>
            <span className="demo-chip">日本語 / English</span>
          </div>
          <div className="demo-broadcast-targets">
            <div className="demo-logset__game demo-logset__game--compact">
              <div className="demo-logset__head"><span>更新履歴</span><span className="demo-chip">日本語</span></div>
              <ul>
                <li className="is-new">
                  <b>v1.3.0</b>
                  <span>新ステージ「雪原」を追加しました</span>
                </li>
              </ul>
            </div>
            <div className="demo-logset__game demo-logset__game--compact">
              <div className="demo-logset__head"><span>Changelog</span><span className="demo-chip">English</span></div>
              <ul>
                <li className="is-new">
                  <b>v1.3.0</b>
                  <span>Added the new Snowfield stage</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      );
    default:
      return assertNever(stage);
  }
}

function renderClipStage(stage: StoryStage<"clip">): ReactNode {
  switch (stage) {
    case "pinpoint":
      return (
        <div className="demo-stack">
          <div className="demo-card-list">
            <div className="demo-clip__item">
              <span className="demo-clip__source">
                <Bug size={14} aria-hidden="true" />
                <b>RPGツクール MZ</b>
                <span className="demo-clip__kind">雪原の村 · イベント #12</span>
              </span>
              <code className="demo-clip__text">TypeError: Cannot read properties of null</code>
              <small className="demo-clip__trail">直前の操作: 村長と会話 → 選択肢「はい」 → コモンイベント #4（最大 30 件記録）</small>
            </div>
            <div className="demo-clip__item">
              <span className="demo-clip__source">
                <Bug size={14} aria-hidden="true" />
                <b>ティラノスクリプト</b>
                <span className="demo-clip__kind">scene3.ks · 142 行目</span>
              </span>
              <code className="demo-clip__text">シナリオ参照エラー: *ending_b が見つかりません</code>
              <small className="demo-clip__trail">直前の操作: 分岐ラベル *route_ice → ジャンプ命令実行</small>
            </div>
          </div>
        </div>
      );
    case "dedupe":
      return (
        <div className="demo-clip-grid">
          <div className="demo-clip__stream">
            <span className="demo-logset__caption">届く自動レポート</span>
            <div className="demo-kv">
              <code className="demo-clip__text">雪原の村 #12 TypeError</code>
              <span className="demo-chip">v1.2.0</span>
            </div>
            <div className="demo-kv">
              <code className="demo-clip__text">雪原の村 #12 TypeError</code>
              <span className="demo-chip">v1.2.0</span>
            </div>
            <div className="demo-kv">
              <code className="demo-clip__text">scene3.ks:142 未定義</code>
              <span className="demo-chip">v1.2.0</span>
            </div>
          </div>
          <div className="demo-clip__cases">
            <span className="demo-logset__caption">原因ごとに 1 件へ集約</span>
            <div className="demo-clip__case">
              <b>雪原の村 · イベント #12</b>
              <span><Stack size={13} aria-hidden="true" /><b>10 回</b> · <span>8 端末</span></span>
              <span className="demo-clip__delivery is-emphasis"><CheckCircle size={14} aria-hidden="true" />影響の大きい不具合から着手</span>
            </div>
            <div className="demo-clip__case">
              <b>scene3.ks · 142 行目</b>
              <span><Stack size={13} aria-hidden="true" /><b>3 回</b> · <span>2 端末</span></span>
              <span className="demo-clip__delivery">修正版での再発有無も追跡</span>
            </div>
          </div>
        </div>
      );
    case "ai-triage":
      return (
        <div className="demo-stack">
          <div className="demo-panel-head">
            <span>「AI に導入をまかせる」（ChatGPT · Claude · Gemini）</span>
            <span className="demo-chip"><Sparkle size={13} aria-hidden="true" />1 クリック起動</span>
          </div>
          <div className="demo-redact">
            <div className="demo-redact__row">
              <span className="demo-logset__caption">発生時の生パス</span>
              <code>C:\Users\haruka\Games\Hoshi\js\main.js · 203.0.113.42</code>
            </div>
            <div className="demo-redact__arrow">
              <EyeSlash size={15} aria-hidden="true" />
              <span>送信前に自動で伏字化</span>
              <ArrowRight size={14} aria-hidden="true" />
            </div>
            <div className="demo-redact__row demo-redact__row--safe">
              <span className="demo-logset__caption"><ShieldCheck size={13} aria-hidden="true" />届くデータ（AI 相談用に整形コピー）</span>
              <code>C:\Users\[USER]\Games\Hoshi\js\main.js · [IP] · 雪原の村 #12</code>
            </div>
          </div>
        </div>
      );
    default:
      return assertNever(stage);
  }
}

const DEMO_VIEW: {
  readonly [K in LandingService]: {
    readonly label: string;
    readonly renderStage: (stage: StoryStage<K>) => ReactNode;
  };
} = {
  li1: {
    label: "リンクの解決イメージプレビュー",
    renderStage: renderLi1Stage,
  },
  banner: {
    label: "バナーの解決イメージプレビュー",
    renderStage: renderBannerStage,
  },
  logset: {
    label: "更新履歴の解決イメージプレビュー",
    renderStage: renderLogsetStage,
  },
  clip: {
    label: "エラー監視の解決イメージプレビュー",
    renderStage: renderClipStage,
  },
};

export function ServiceStoryDemo<S extends LandingService>(props: StageControlProps<S>) {
  const autoId = useId();
  const prefix = props.panelIdPrefix ?? autoId;
  const containerRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [inViewport, setInViewport] = useState(true);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setInViewport(entry.isIntersecting);
      },
      { threshold: 0.1 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const { stage, episodes, selectStage } = useDemoStage({
    ...props,
    pausedByUser: hovered || focused,
    inViewport,
  });
  const view = DEMO_VIEW[props.service];

  function handleBlurCapture(event: FocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setFocused(false);
    }
  }

  return (
    <div
      ref={containerRef}
      className="demo"
      role="region"
      aria-label={view.label}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={handleBlurCapture}
    >
      <LpTabs
        className="demo__bar"
        label="解決イメージの場面切り替え"
        value={stage}
        onChange={(id) => {
          const matched = episodes.find((ep) => ep.id === id);
          if (matched) selectStage(matched.id);
        }}
        options={episodes.map((ep, index) => ({
          id: ep.id,
          label: ep.shortLabel,
          panelId: `${prefix}-${ep.id}`,
          prefix: <span className="demo__tab-num" aria-hidden="true">{index + 1}</span>,
        }))}
      />
      <div className="demo__body">
        {episodes.map((ep) => {
          const active = ep.id === stage;
          const panelId = `${prefix}-${ep.id}`;
          return (
            <div
              key={ep.id}
              id={panelId}
              role="tabpanel"
              aria-labelledby={`${panelId}-tab`}
              className={`demo__stage${active ? " is-active" : ""}`}
              aria-hidden={!active}
            >
              {view.renderStage(ep.id)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
