import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useLocation, useMatch, useNavigate } from "react-router-dom";
import { ArrowRight, Bug, CaretRight, ChatCircleText, CheckCircle, Copy, Devices, GearSix, Lightning, PlugsConnected, Sparkle, SquaresFour } from "@phosphor-icons/react";
import {
  AccountMenu,
  AppShell,
  CommandPalette,
  LogoutDialog,
  OnboardingTour,
  SearchButton,
  ServiceGlyph,
  SidebarFooter,
  SidebarNavigation,
  SidebarSwitchButton,
  WorkTabs as SharedWorkTabs,
  WorkspaceSwitcher,
  useCommandPalette,
  useToast,
  type OnboardingStep,
  type PaletteAiAvailability,
  type PaletteItem,
  type PaletteSearchResult,
  type SidebarDocItem,
  type SidebarNavItem,
} from "@service-arito/ui";
import {
  ACCOUNT_ORIGIN,
  contextSearch,
  getService,
  LISTED_SERVICES,
  settingsHref,
  type Theme,
  type WorkContext,
} from "@service-arito/brand";
import { supportHref, type SavedWorkContext, type SettingsScreenId } from "@service-arito/brand/contracts";
import { useFeedbackDialog } from "../components/support";
import { useChangelog } from "../components/changelog";
import { peekSharedSummary, readIntentStatus, readSharedSummary, saveSharedTheme, searchIntent, searchShared, selectIntent } from "./shared-api";
import { logout, type DomainProject, type Session } from "./session";
import { useWorkContext } from "./work-context";
import { version } from "../../package.json";

export function pageTitle(pathname: string): string {
  if (/^\/app\/projects\/[^/]+\/feedback\/[^/]+/u.test(pathname)) return "フィードバック詳細";
  if (/^\/app\/projects\/[^/]+\/feedback/u.test(pathname)) return "フィードバック";
  if (/^\/app\/projects\/[^/]+\/issues\/[^/]+/u.test(pathname)) return "エラー詳細";
  if (/^\/app\/projects\/[^/]+\/issues/u.test(pathname)) return "エラー";
  if (/^\/app\/projects\/[^/]+\/setup/u.test(pathname)) return "セットアップ";
  return "エラー監視";
}

export function switchedPath(pathname: string, search: string, target: DomainProject): string {
  const base = `/app/projects/${target.id}`;
  const match = /^\/app\/projects\/[^/]+\/([^/]+)(?:\/([^/]+))?/u.exec(pathname);
  if (!match) return `${base}/issues`;
  const [, section, sub] = match;
  if (section === "setup") return `${base}/setup`;
  if (section === "feedback") return `${base}/feedback${sub === undefined ? search : ""}`;
  if (section === "issues") return `${base}/issues${sub === undefined ? search : ""}`;
  return `${base}/issues`;
}

const groups = [
  { id: "screens", label: "画面" },
  { id: "actions", label: "操作" },
  { id: "circles", label: "サークル" },
  { id: "works", label: "作品" },
  { id: "links", label: "リンク" },
  { id: "banners", label: "バナー" },
  { id: "entries", label: "更新履歴" },
  { id: "clips", label: "エラー監視" },
  { id: "members", label: "メンバー" },
];

const screenNames: Record<SettingsScreenId, string> = {
  "account.profile": "プロフィール",
  "account.security": "ログインとセキュリティ",
  "account.integrations": "許可済みの外部連携",
  "circles.list": "サークル一覧",
  "circle.members": "メンバー",
  "circle.invitations": "メンバーの招待",
  "circle.permissions": "権限グループ",
  "circle.works": "作品一覧",
  "circle.integrations": "サークルの外部連携",
  "circle.settings": "サークル設定",
  "work.settings": "作品の設定",
};

function unavailableServices(services: Readonly<Session["services"]>) {
  return Object.fromEntries(
    LISTED_SERVICES.filter((service) => !services.some((allowed) => allowed.id === service.id)).map((service) => [
      service.id,
      "このサービスを利用する権限がありません",
    ]),
  );
}

export function WorkTabs({
  services,
  context,
  variant,
  inboxCount,
  base,
  subNavigation,
  hasActiveChild,
}: {
  services: Readonly<Session["services"]>;
  context: WorkContext;
  variant: "bar" | "mobile" | "header" | "menu" | "sidebar";
  inboxCount?: number | null;
  base: string;
  subNavigation?: ReactNode;
  hasActiveChild?: boolean;
}) {
  const { showToast } = useToast();
  const returnTo = `https://clip.releasekit.example.com${base}`;
  return (
    <SharedWorkTabs
      current="clip"
      source="clip"
      context={context}
      variant={variant}
      inboxCount={inboxCount}
      subNavigation={subNavigation}
      hasActiveChild={hasActiveChild}
      unavailable={unavailableServices(services)}
      onUnavailableSelect={(_service, reason) => showToast(reason, "info")}
      renderLink={(tab, { href: _href, ...props }) =>
        tab.id === "overview" ? (
          <a {...props} href={settingsHref("/app", context, "clip", returnTo)} />
        ) : tab.id === "clip" ? (
          <Link {...props} to={base === "/app" ? "/app?view=all" : `${base}/issues`} />
        ) : (
          <a {...props} href={_href} />
        )
      }
    />
  );
}

const CLIP_ONBOARDING_STEPS: readonly OnboardingStep[] = [
  {
    title: "AI でワンクリック導入",
    description: "MCP 承認だけで自動導入",
    visual: (
      <div className="ob-vis ob-vis--ai">
        <div className="ob-vis__ai-pills">
          <span className="ob-vis__ai-pill is-active"><Sparkle size={11} />ChatGPT</span>
          <span className="ob-vis__ai-pill">Claude</span>
          <span className="ob-vis__ai-pill">Gemini</span>
          <span className="ob-vis__ai-pill"><Copy size={11} />コピー</span>
        </div>
        <div className="ob-vis__dl">
          <PlugsConnected size={14} />
          <span>ReleaseKit MCP を承認</span>
        </div>
      </div>
    ),
  },
  {
    title: "自動で収集・定期監視",
    description: "発生箇所・回数・端末数を集計",
    visual: (
      <div className="ob-vis ob-vis--issues">
        <div className="ob-vis__row is-active">
          <span className="vdot vdot--sm vdot--danger" />
          <span className="ob-vis__line ob-vis__line--lg" />
          <span className="ob-vis__mini-stat num"><Lightning size={11} />12</span>
          <span className="ob-vis__mini-stat num"><Devices size={11} />4</span>
        </div>
        <div className="ob-vis__row">
          <span className="vdot vdot--sm vdot--ok" />
          <span className="ob-vis__line ob-vis__line--md" />
          <span className="ob-vis__mini-stat num"><Lightning size={11} />2</span>
          <span className="ob-vis__mini-stat num"><Devices size={11} />1</span>
        </div>
      </div>
    ),
  },
  {
    title: "AI コピーで素早く修正",
    description: "診断データを 1 クリックでコピー",
    visual: (
      <div className="ob-vis ob-vis--flow">
        <span className="ob-vis__chip"><Bug size={14} /></span>
        <ArrowRight size={13} className="ob-vis__arrow" />
        <span className="ob-vis__chip is-active"><Copy size={13} />AI</span>
        <ArrowRight size={13} className="ob-vis__arrow" />
        <span className="ob-vis__chip"><CheckCircle size={14} /></span>
      </div>
    ),
  },
];

export function ClipShell({
  session,
  projects,
  banner,
  onSignedOut,
  onThemeChange,
  children,
}: {
  session: Session;
  projects: DomainProject[];
  banner?: ReactNode;
  onSignedOut: () => void;
  onThemeChange: (theme: Theme) => void;
  children: ReactNode;
}) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const work = useWorkContext();
  const match = useMatch("/app/projects/:projectId/*");
  const project = projects.find((p) => p.id === match?.params.projectId && p.permissions.includes("clip.view"));
  const context: WorkContext = work.value
    ? { circleId: work.value.circleId, ...(work.value.workId ? { workId: work.value.workId } : {}) }
    : {};
  const palette = useCommandPalette();
  const feedback = useFeedbackDialog(session.account);
  const changelog = useChangelog();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [aiAvailability, setAiAvailability] = useState<PaletteAiAvailability>({ enabled: false, reason: "確認中" });

  useEffect(() => {
    if (!palette.open) return;
    const controller = new AbortController();
    setAiAvailability({ enabled: false, reason: "確認中" });
    void readIntentStatus(controller.signal)
      .then((status) => {
        if (!controller.signal.aborted) {
          setAiAvailability(status.enabled ? { enabled: true } : { enabled: false, reason: "未設定" });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setAiAvailability({
            enabled: false,
            reason: error instanceof Error ? error.message : "AI案内を取得できませんでした。",
          });
        }
      });
    return () => controller.abort();
  }, [palette.open]);

  const [inboxCount, setInboxCount] = useState<number | null>(() => {
    if (!project) return null;
    const cached = peekSharedSummary([{ circleId: project.circleId, workId: project.id }]);
    const clip = cached?.works[0]?.services.clip;
    return clip?.status === "ready" ? clip.value.attention.value : null;
  });

  useEffect(() => {
    if (!project) {
      setInboxCount(null);
      return;
    }
    const targets = [{ circleId: project.circleId, workId: project.id }];
    const cached = peekSharedSummary(targets);
    if (cached) {
      const clip = cached.works[0]?.services.clip;
      setInboxCount(clip?.status === "ready" ? clip.value.attention.value : null);
      return;
    }
    const controller = new AbortController();
    void readSharedSummary(targets, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        const clip = result.works[0]?.services.clip;
        setInboxCount(clip?.status === "ready" ? clip.value.attention.value : null);
      },
      () => {
        if (!controller.signal.aborted) setInboxCount(null);
      },
    );
    return () => controller.abort();
  }, [project?.circleId, project?.id]);

  const base = project ? `/app/projects/${project.id}` : "/app";
  const inSetup = Boolean(project && pathname.startsWith(`${base}/setup`));
  const nav: SidebarNavItem[] = project
    ? [
        {
          id: "issues",
          label: "エラー",
          icon: <Bug size={18} aria-hidden="true" />,
          href: `${base}/issues`,
          active: pathname.startsWith(`${base}/issues`),
          ...(inboxCount ? { badge: String(inboxCount) } : {}),
        },
        {
          id: "feedback",
          label: "フィードバック",
          icon: <ChatCircleText size={18} aria-hidden="true" />,
          href: `${base}/feedback`,
          active: pathname.startsWith(`${base}/feedback`),
        },
        {
          id: "setup",
          label: "セットアップ",
          icon: <Sparkle size={18} aria-hidden="true" />,
          href: `${base}/setup`,
          active: inSetup,
        },
      ]
    : [{ id: "works", label: "作品を選択", icon: <SquaresFour size={18} aria-hidden="true" />, href: "/app?view=all", active: true }];

  const subNavigation = (
    <SidebarNavigation
      items={nav}
      renderLink={(item, { href: _href, ...props }) => <Link {...props} to={item.href} />}
    />
  );

  const available = projects.filter((p) => p.permissions.includes("clip.view"));
  const circles = [
    ...new Map(
      available.map((p) => [
        p.circleId,
        { id: p.circleId, name: p.circleName, iconUrl: p.circleIconUrl, workCount: available.filter((w) => w.circleId === p.circleId).length },
      ]),
    ).values(),
  ];

  async function switchWork(value: NonNullable<SavedWorkContext>) {
    const target = available.find((p) => p.id === value.workId && p.circleId === value.circleId);
    if (!target) throw new Error("作品を選び直してください。");
    await work.select(value, switchedPath(pathname, search, target));
  }

  async function themeChange(theme: Theme) {
    await saveSharedTheme({ theme });
    onThemeChange(theme);
  }

  const clipDocs: SidebarDocItem[] = project
    ? [
        { id: "setup", label: "AI ワンクリック導入ガイド", onSelect: () => navigate(`${base}/setup`), audience: "all" },
        { id: "api-docs", label: "API・MCP 連携ガイド", href: `${ACCOUNT_ORIGIN}/docs/integrations/setup.md`, external: true, audience: "developer" },
      ]
    : [{ id: "api-docs", label: "API・MCP 連携ガイド", href: `${ACCOUNT_ORIGIN}/docs/integrations/setup.md`, external: true, audience: "developer" }];

  const returnTo = `${new URL(getService("clip").href).origin}/app${project ? `/projects/${project.id}` : ""}`;
  const accountMenu = (variant: "sidebar" | "header") => (
    <AccountMenu
      variant={variant}
      user={{ name: session.account.displayName, email: session.account.email, avatarUrl: session.account.avatarUrl }}
      theme={session.account.theme}
      onThemeChange={themeChange}
      settingsHref={settingsHref("/app/account/profile", context, "clip", returnTo)}
      securityHref={settingsHref("/app/account/security", context, "clip", returnTo)}
      integrationsHref={settingsHref("/app/account/integrations", context, "clip", returnTo)}
      onLogout={() => setLogoutOpen(true)}
      version={version}
      onChangelog={changelog.open}
      onReplayOnboarding={() => setOnboardingOpen(true)}
      docs={clipDocs}
      developerMode={session.account.developerMode}
      supportHref={supportHref("clip")}
      onFeedback={feedback.enabled ? feedback.open : undefined}
      termsHref={`${ACCOUNT_ORIGIN}/terms/clip`}
      privacyHref={`${ACCOUNT_ORIGIN}/privacy/clip`}
    />
  );

  const items: PaletteItem[] = available.length
    ? [
        {
          id: "clip:screen:overview",
          group: "screens",
          title: "全作品の概要",
          icon: <SquaresFour size={18} aria-hidden="true" />,
          onSelect: () => navigate("/app?view=all"),
        },
      ]
    : [];

  async function searchPalette(query: string, signal: AbortSignal): Promise<PaletteSearchResult> {
    const result = await searchShared({ query, context: work.value, limit: 50 }, signal);
    return {
      services: result.services,
      hasMore: result.hasMore,
      items: result.results.map((entry) => ({
        id: entry.id,
        group: entry.group,
        title: entry.title,
        subtitle: entry.subtitle,
        icon: <ServiceGlyph icon={getService(entry.service).icon} size={18} />,
        onSelect: async () => {
          const url = new URL(entry.href);
          const path = `${url.pathname}${url.search}`;
          if ((entry.group === "works" || entry.group === "circles") && entry.circleId) {
            await work.select(
              { circleId: entry.circleId, workId: entry.workId ?? null },
              entry.service === "clip" ? path : `${pathname}${search}`,
            );
          } else if (entry.service === "clip") {
            navigate(path);
          }
          if (entry.service !== "clip") window.location.assign(entry.href);
        },
      })),
    };
  }

  const target = {
    ...(work.value ? { circleId: work.value.circleId } : {}),
    ...(work.value?.workId ? { workId: work.value.workId } : {}),
  };

  async function searchAi(text: string, signal: AbortSignal) {
    const result = await searchIntent({ text, ...target }, signal);
    return {
      outcome: result.outcome,
      items: result.screenIds.map((screenId) => ({
        id: `account:intent:${screenId}`,
        group: "screens",
        title: screenNames[screenId],
        icon: <GearSix size={18} aria-hidden="true" />,
        onSelect: async () => {
          const selection = await selectIntent({ requestId: result.requestId, screenId, ...target });
          window.location.assign(new URL(selection.path, ACCOUNT_ORIGIN).href);
        },
      })),
    };
  }

  const workspaceSwitcher = (
    <WorkspaceSwitcher
      circles={circles}
      works={available.map((p) => ({ id: p.id, circleId: p.circleId, name: p.name, iconUrl: p.iconUrl }))}
      value={work.value}
      loading={work.loading}
      error={work.error}
      onRetry={work.retry}
      onSelect={switchWork}
      managementHref={`${ACCOUNT_ORIGIN}/app/circles${contextSearch(context, "clip")}`}
      requiredWork
    />
  );

  const titleText = pageTitle(pathname);
  const breadcrumb = (
    <>
      {project && (
        <span>
          {project.circleName}
          <span className="topbar__sep" aria-hidden="true"> / </span>
        </span>
      )}
      {project && (
        <span>
          {project.name}
          <span className="topbar__sep" aria-hidden="true"> / </span>
        </span>
      )}
      <span className="topbar__title" aria-current="page">{titleText}</span>
    </>
  );

  function handleBrandClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    navigate("/app");
  }

  const workspaceSwitchAction = session.workspaceSwitch
    ? <SidebarSwitchButton {...session.workspaceSwitch} />
    : undefined;

  return (
    <>
      <AppShell
        service="clip"
        brandHref="/app"
        onBrandClick={handleBrandClick}
        routeKey={pathname}
        title={titleText}
        breadcrumb={breadcrumb}
        contentWidth={inSetup ? "narrow" : "wide"}
        navigationLabel="作品内"
        tabs={
          <WorkTabs
            services={session.services}
            context={context}
            variant="sidebar"
            inboxCount={inboxCount}
            base={base}
            subNavigation={subNavigation}
            hasActiveChild={nav.some((item) => item.active)}
          />
        }
        mobileTabs={<WorkTabs services={session.services} context={context} variant="mobile" inboxCount={inboxCount} base={base} />}
        mobileEnd={
          <>
            <SearchButton variant="mobile" onClick={palette.show} />
            {accountMenu("header")}
          </>
        }
        onSearch={palette.show}
        workspace={workspaceSwitcher}
        navigation={null}
        footer={<SidebarFooter accountMenu={accountMenu("sidebar")} switchAction={workspaceSwitchAction} />}
      >
        {project && (
          <nav className="clip-mobile-context" aria-label="現在選択中の作品">
            <Link className="clip-mobile-context__chip" to="/app?view=all">
              <span className="clip-mobile-context__names">
                <small>{project.circleName}</small>
                <b>{project.name}</b>
              </span>
              <CaretRight size={14} aria-hidden="true" />
            </Link>
          </nav>
        )}
        {banner}
        {children}
      </AppShell>
      <CommandPalette
        open={palette.open}
        onClose={palette.close}
        groups={groups}
        items={items}
        onSearch={searchPalette}
        onAiSearch={searchAi}
        aiAvailability={aiAvailability}
      />
      <LogoutDialog
        open={logoutOpen}
        onClose={() => setLogoutOpen(false)}
        logout={async () => {
          await logout("all");
          onSignedOut();
        }}
      />
      <OnboardingTour
        service="clip"
        storageKey="arito:onboarding:v1:clip"
        steps={CLIP_ONBOARDING_STEPS}
        open={onboardingOpen}
        onClose={() => setOnboardingOpen(false)}
        autoOpen
      />
      {feedback.dialog}
      {changelog.dialog}
    </>
  );
}
