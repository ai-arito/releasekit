import { ACCOUNT_ORIGIN, contextSearch, getService, LISTED_SERVICES, settingsHref, type Theme, type WorkContext } from "@service-arito/brand";
import { supportHref, type IntentNavigationResult, type IntentNavigationSelection, type IntentNavigationStatus, type PaletteSearchResponse,
  type SavedWorkContext, type SettingsScreenId, type WorkContextSnapshot, type WorkSummaryResponse } from "@service-arito/brand/contracts";
import { AccountMenu, AccountMenuSkeleton, AppShell, AppShellSkeleton, Avatar, Button, ChangelogModal, CommandPalette, ExpiredScreen, IconButton, IconButtonSkeleton, LoadErrorScreen, LogoutDialog, Notice,
  OnboardingTour, PageHeading, PermissionNotice, SearchButton, Segments, SidebarSwitchButton, Surface, SidebarFooter,
  useCommandPalette, useNavigationGuard, useSessionRevalidation, useToast, WorkspaceSwitcher, type OnboardingStep, type PaletteAiAvailability, type PaletteSearchResult, type SidebarDocItem } from "@service-arito/ui";
import { ArrowsDownUp, Books, CaretDown, CaretLeft, CaretRight, DownloadSimple, Funnel,
  LinkSimple, MagnifyingGlass, X, XCircle } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { managementPath, parseContext, selectableCircles } from "../../shared/management-context";
import { contextRevisionSchema, contextSnapshotSchema } from "../../shared/unified-contracts";
import { CircleLinks } from "../components/circle-links";
import { useLi1Changelog } from "../components/changelog-button";
import { feedbackAvailable, Li1FeedbackDialog } from "../components/feedback-button";
import { WorkTabs } from "../components/service-navigation";
import { accountCircleHref } from "../lib/account-links";
import { identifyUser } from "../lib/analytics";
import { api, ApiClientError, download, errorMessage, jsonBody } from "../lib/api";
import { loadCirclePage, PAGE_SIZE } from "../lib/dashboard-data";
import { embedGuidePath } from "../lib/guide-return";
import { LINK_SORTS, listPath, parseListView, type LinkSort, type ListView } from "../lib/list-view";
import { applyTheme, storedTheme } from "../lib/theme";
import type { CirclePage, Li1Permission } from "../lib/types";

const AUTH_ATTEMPT = "li1:sso-attempt";
const NO_WORK = "none";
const DEFAULT_VIEW: ListView = { sort: "created", query: "", withoutWork: false, source: "all" };
const legal = { service: "li1" as const, termsHref: `${ACCOUNT_ORIGIN}/terms/li1`, privacyHref: `${ACCOUNT_ORIGIN}/privacy/li1`, supportHref: supportHref("li1") };
const GROUPS = [{ id: "screens", label: "画面" }, { id: "actions", label: "操作" }, { id: "circles", label: "サークル" }, { id: "works", label: "作品" },
  { id: "links", label: "リンク" }, { id: "banners", label: "バナー" }, { id: "entries", label: "更新履歴" }, { id: "clips", label: "エラー監視" }, { id: "members", label: "メンバー" }];
const SCREEN_LABELS: Record<SettingsScreenId, string> = { "account.profile": "プロフィール", "account.security": "ログインとセキュリティ", "account.integrations": "許可したアプリ",
  "circles.list": "すべてのサークル", "circle.members": "メンバー", "circle.invitations": "メンバーを招待", "circle.permissions": "権限", "circle.works": "作品",
  "circle.integrations": "API 連携", "circle.settings": "サークル設定", "work.settings": "作品の設定" };
const SOURCE_OPTIONS = [{ id: "all", label: "すべて" }, { id: "manual", label: "手動" },
  ...(["banner", "logset"] as const).map(id => ({ id, label: getService(id).name }))];

const LI1_ONBOARDING_STEPS: readonly OnboardingStep[] = [
  {
    title: "短い固定 URL を発行",
    description: "長い URL を変わらない 1 本へ",
    visual: (
      <div className="ob-vis ob-vis--shorten">
        <span className="ob-vis__pill ob-vis__pill--muted">store.example/app/12345</span>
        <span className="ob-vis__arrow">↓</span>
        <span className="ob-vis__pill ob-vis__pill--strong">
          <span className="vdot vdot--active" />
          <span>links.releasekit.example.com/aB3x9</span>
        </span>
      </div>
    ),
  },
  {
    title: "QR・ゲームにそのまま貼る",
    description: "ボタンにもチラシにもそのまま設置",
    visual: (
      <div className="ob-vis ob-vis--qr">
        <svg className="ob-vis__qr" viewBox="0 0 44 44" width="56" height="56" fill="currentColor">
          <rect x="2" y="2" width="14" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="3" />
          <rect x="6" y="6" width="6" height="6" rx="1" />
          <rect x="28" y="2" width="14" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="3" />
          <rect x="32" y="6" width="6" height="6" rx="1" />
          <rect x="2" y="28" width="14" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="3" />
          <rect x="6" y="32" width="6" height="6" rx="1" />
          <rect x="20" y="20" width="5" height="5" rx="1" />
          <rect x="28" y="20" width="5" height="5" rx="1" />
          <rect x="20" y="28" width="5" height="5" rx="1" />
          <rect x="28" y="28" width="6" height="6" rx="1" />
          <rect x="36" y="36" width="6" height="6" rx="1" />
          <rect x="20" y="37" width="5" height="5" rx="1" />
        </svg>
        <div className="ob-vis__qr-meta">
          <span className="ob-vis__pill ob-vis__pill--strong">links.releasekit.example.com/aB3x9</span>
          <span className="ob-vis__bar" />
        </div>
      </div>
    ),
  },
  {
    title: "あとから行き先を切替",
    description: "差し替えも日時予約もワンクリック",
    visual: (
      <div className="ob-vis ob-vis--switch">
        <span className="ob-vis__pill ob-vis__pill--strong">
          <span className="vdot vdot--scheduled" />
          <span>links.releasekit.example.com/aB3x9</span>
        </span>
        <div className="ob-vis__routes">
          <span className="ob-vis__pill ob-vis__pill--strike">example.com/v1</span>
          <span className="ob-vis__pill ob-vis__pill--next">example.com/sale</span>
        </div>
      </div>
    ),
  },
];

function roleLabel(role: "owner" | "admin" | "member"): string {
  return role === "owner" ? "オーナー" : role === "admin" ? "管理者" : "メンバー";
}

function missingPermissionAction(permissions: readonly Li1Permission[]): string | null {
  if (!permissions.includes("link.view")) return "リンクの閲覧";
  const missing: string[] = [];
  if (!permissions.includes("link.create")) missing.push("作成");
  if (!permissions.includes("link.update")) missing.push("編集");
  if (!permissions.includes("link.delete")) missing.push("削除");
  return missing.length > 0 ? `リンクの${missing.join("・")}` : null;
}

export function DashboardPage() {
  const location = useLocation();
  const parsed = parseContext(location.search);
  const view = parseListView(location.search, parsed);
  const context = view ? parsed : null;
  const explicit = ["circle", "work", "from"].some(key => new URLSearchParams(location.search).has(key));
  return <Dashboard context={context} explicit={explicit} view={view ?? DEFAULT_VIEW} />;
}

function Dashboard({ context, explicit, view }: { context: WorkContext | null; explicit: boolean; view: ListView }) {
  const navigate = useNavigate();
  const guard = useNavigationGuard();
  const { showToast } = useToast();
  const palette = useCommandPalette();
  const changelog = useLi1Changelog();
  const [aiAvailability, setAiAvailability] = useState<PaletteAiAvailability>({ enabled: false, reason: "読み込み中" });
  const [savedRevision, setSavedRevision] = useState<number | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [contextAttempt, setContextAttempt] = useState(0);
  const [contextLoading, setContextLoading] = useState(true);
  const filterKey = JSON.stringify([context?.circleId ?? null, context?.workId ?? null, context?.source ?? null,
    view.source, view.withoutWork, view.sort, view.query]);
  const [page, setPage] = useState({ filterKey, offset: 0 });
  useEffect(() => { setPage(current => current.filterKey === filterKey ? current : { filterKey, offset: 0 }); }, [filterKey]);
  const offset = page.filterKey === filterKey ? page.offset : 0;
  const setOffset = (value: number) => setPage({ filterKey, offset: value });
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ key: string; offset: number; data: CirclePage } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [query, setQuery] = useState(view.query);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const written = useRef(view.query);
  const mounted = useRef(true);
  const hasSessionRef = useRef(false);
  const signingInRef = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (view.query === written.current) return;
    written.current = view.query; setQuery(view.query);
  }, [view.query]);
  const data = snapshot?.data;
  const circles = selectableCircles(data?.session.circles ?? []);
  const circle = data?.session.circles.find(item => item.id === data.circleId) ?? null;
  const work = circle?.works.find(item => item.id === data?.workId) ?? null;
  const navigationContext: WorkContext = circle ? { circleId: circle.id, ...(work ? { workId: work.id } : {}), source: context?.source ?? "li1" } : {};
  const filterContext = context && (context.circleId !== undefined || context.workId !== undefined) ? context : navigationContext;
  useEffect(() => {
    const next = query.trim();
    if (!context || next === view.query) return;
    const timer = setTimeout(() => { written.current = next; navigate(listPath(filterContext, { ...view, query: next }), { replace: true }); }, 300);
    return () => clearTimeout(timer);
  }, [query, view.query, view.sort, view.withoutWork, view.source, filterContext.circleId, filterContext.workId, filterContext.source, context]);
  const requestKey = JSON.stringify([filterKey, offset, revision]);
  const currentKey = useRef(requestKey); currentKey.current = requestKey;
  const next = managementPath(context ?? {});
  const loginHref = `/api/v1/auth/start?next=${encodeURIComponent(next)}`;
  const dirtyRef = useRef(guard.dirty);
  dirtyRef.current = guard.dirty;
  const nextRef = useRef(next);
  nextRef.current = next;
  const loginHrefRef = useRef(loginHref);
  loginHrefRef.current = loginHref;

  const trySilentSso = useCallback((): boolean => {
    if (dirtyRef.current || signingInRef.current) return false;
    try {
      const attempt = sessionStorage.getItem(AUTH_ATTEMPT);
      if (attempt === nextRef.current || attempt === "signed-out") return false;
      sessionStorage.setItem(AUTH_ATTEMPT, nextRef.current);
    } catch {
      return false;
    }
    signingInRef.current = true;
    setSigningIn(true);
    guard.allowUnload();
    window.location.assign(loginHrefRef.current);
    return true;
  }, [guard]);

  const handleUnauthorized = useCallback(() => {
    if (!mounted.current || signingInRef.current) return;
    if (!hasSessionRef.current && trySilentSso()) return;
    setExpired(true);
  }, [trySilentSso]);

  const changed = useCallback(() => { if (mounted.current) setRevision(value => value + 1); }, []);
  const patchSnapshot = useCallback((updater: (current: CirclePage) => CirclePage) => {
    if (!mounted.current) return;
    setSnapshot(current => current ? { ...current, data: updater(current.data) } : current);
  }, []);
  const authenticationFailed = useCallback((caught: unknown) => {
    if (!mounted.current) return;
    if (caught instanceof ApiClientError && caught.status === 401) handleUnauthorized();
    if (caught instanceof ApiClientError && caught.status === 403) changed();
  }, [changed, handleUnauthorized]);
  const refresh = useSessionRevalidation(async signal => {
    setLoading(true);
    return { key: requestKey, offset, data: await loadCirclePage(context, view, offset, signal) };
  }, result => {
    if (result.key !== currentKey.current) return;
    hasSessionRef.current = true;
    signingInRef.current = false;
    setSigningIn(false);
    setSnapshot(result); setLoading(false); setError(null); setExpired(false);
    identifyUser(result.data.session.account);
    try { sessionStorage.removeItem(AUTH_ATTEMPT); } catch {}
  }, caught => {
    setLoading(false);
    if (caught instanceof ApiClientError && caught.status === 401) {
      setError(null);
      handleUnauthorized();
      return;
    }
    setError(errorMessage(caught));
  }, requestKey);

  useEffect(() => {
    const controller = new AbortController();
    setContextLoading(true); setContextError(null);
    api<WorkContextSnapshot>("/shared/work-context", { signal: controller.signal }).then(value => {
      if (controller.signal.aborted) return;
      setSavedRevision(value.revision); setContextLoading(false);
      if (!explicit && context !== null && value.context) navigate(listPath({ circleId: value.context.circleId,
        ...(value.context.workId ? { workId: value.context.workId } : {}), source: "li1" }, view), { replace: true });
    }, caught => {
      if (controller.signal.aborted) return;
      setSavedRevision(null);
      if (caught instanceof ApiClientError && ((caught.status === 403 && caught.code === "FORBIDDEN") || (caught.status === 404 && caught.code === "NOT_FOUND"))) {
        const detail = contextRevisionSchema.safeParse(caught.details);
        if (detail.success) setSavedRevision(detail.data.revision);
      }
      setContextLoading(false); setContextError(errorMessage(caught)); authenticationFailed(caught);
    });
    return () => controller.abort();
  }, [contextAttempt]);
  useEffect(() => {
    if (data) { setTheme(data.session.account.theme); applyTheme(data.session.account.theme, true); }
  }, [data?.session.account.theme]);
  const ready = snapshot?.key === requestKey && !loading && !error && !expired;
  const requestedWorkId = context?.workId ?? (context?.circleId === undefined ? work?.id : undefined);
  const requestedWork = circle?.works.find(item => item.id === requestedWorkId) ?? null;
  const selected: SavedWorkContext = circle ? { circleId: circle.id, workId: work?.id ?? null } : null;
  const [inboxCount, setInboxCount] = useState<number | null>(null);
  useEffect(() => {
    if (!circle || !work) { setInboxCount(null); return; }
    const controller = new AbortController();
    api<WorkSummaryResponse>("/shared/work-summary", { method: "POST", signal: controller.signal, ...jsonBody({ targets: [{ circleId: circle.id, workId: work.id }] }) })
      .then(result => {
        if (controller.signal.aborted) return;
        const clip = result.works[0]?.services.clip;
        setInboxCount(clip?.status === "ready" ? clip.value.attention.value : null);
      }, caught => {
        if (controller.signal.aborted) return;
        setInboxCount(null);
        authenticationFailed(caught);
      });
    return () => controller.abort();
  }, [circle?.id, work?.id, authenticationFailed]);
  const returnTo = `https://li1.releasekit.example.com${managementPath(navigationContext)}`;
  const accountHref = settingsHref("/app/account/profile", navigationContext, "li1", returnTo);
  const securityHref = settingsHref("/app/account/security", navigationContext, "li1", returnTo);
  const integrationsHref = settingsHref("/app/account/integrations", navigationContext, "li1", returnTo);
  const circleHref = (target: "overview" | "members" | "works") => circle ? accountCircleHref(target, circle.id, returnTo) : undefined;
  const keptView = { ...view, query: query.trim() };
  function handleBrandClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    guard.confirm(() => navigate("/app"));
  }
  function guarded<T>(action: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => guard.confirm(() => void action().then(resolve, reject), () => reject(new Error("切替を取り消しました"))));
  }
  async function saveSelection(value: NonNullable<SavedWorkContext>) {
    return guarded(async () => {
      if (savedRevision === null) throw new Error("作業対象を読み込めませんでした");
      try {
        const result = await api<WorkContextSnapshot>("/shared/work-context", { method: "PUT", ...jsonBody({ context: value, expectedRevision: savedRevision }) });
        if (!mounted.current) return;
        setSavedRevision(result.revision); setContextError(null); palette.close();
        navigate(listPath({ circleId: value.circleId, ...(value.workId ? { workId: value.workId } : {}), source: "li1" }, { ...keptView, withoutWork: false }));
      } catch (caught) {
        if (caught instanceof ApiClientError && caught.code === "CONTEXT_CONFLICT") {
          const latest = contextSnapshotSchema.safeParse(caught.details);
          if (latest.success && mounted.current) setSavedRevision(latest.data.revision);
        }
        authenticationFailed(caught); throw caught;
      }
    });
  }
  function selectWork(id: string) {
    if (!circle) return;
    guard.confirm(() => navigate(listPath({ circleId: circle.id, ...(id && id !== NO_WORK ? { workId: id } : {}), source: "li1" }, { ...keptView, withoutWork: id === NO_WORK })));
  }
  function selectSort(sort: LinkSort) { if (context) navigate(listPath(filterContext, { ...keptView, sort })); }
  async function exportCsv(target: { id: string; name: string }) {
    setExporting(true); setExportError(null);
    try {
      const date = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }).replaceAll("-", "");
      await download(`/links/export?circleId=${encodeURIComponent(target.id)}`, `li1-${target.name}-${date}.csv`);
    } catch (caught) {
      if (mounted.current) { setExportError(errorMessage(caught)); authenticationFailed(caught); }
    } finally { if (mounted.current) setExporting(false); }
  }
  useEffect(() => {
    if (!palette.open) return;
    const controller = new AbortController();
    setAiAvailability({ enabled: false, reason: "読み込み中" });
    api<IntentNavigationStatus>("/shared/intent", { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setAiAvailability(value.enabled ? { enabled: true } : { enabled: false, reason: "未設定" });
    }, caught => {
      if (!controller.signal.aborted) { setAiAvailability({ enabled: false, reason: errorMessage(caught) }); authenticationFailed(caught); }
    });
    return () => controller.abort();
  }, [palette.open, authenticationFailed]);
  function openHref(href: string) {
    const url = new URL(href);
    guard.confirm(() => {
      if (url.origin === "https://li1.releasekit.example.com") navigate(url.pathname + url.search);
      else { guard.allowUnload(); window.location.assign(url.href); }
    });
  }
  async function searchPalette(value: string, signal: AbortSignal): Promise<PaletteSearchResult> {
    try {
      const result = await api<PaletteSearchResponse>("/shared/search", { method: "POST", signal, ...jsonBody({ query: value, context: selected, limit: 50 }) });
      return { services: result.services, hasMore: result.hasMore,
        items: result.results.map(item => ({ id: item.id, group: item.group, title: item.title, subtitle: item.subtitle, tag: getService(item.service).name,
          onSelect: () => openHref(item.href) })) };
    } catch (caught) { authenticationFailed(caught); throw caught; }
  }
  async function searchIntent(text: string, signal: AbortSignal) {
    const target = { ...(circle ? { circleId: circle.id } : {}), ...(work ? { workId: work.id } : {}) };
    try {
      const result = await api<IntentNavigationResult>("/shared/intent", { method: "POST", signal, ...jsonBody({ text, ...target }) });
      return { outcome: result.outcome, items: result.screenIds.map(screenId => ({ id: `intent:${result.requestId}:${screenId}`, group: "screens", title: SCREEN_LABELS[screenId], tag: getService("account").name,
        onSelect: async () => {
          const selection = await api<IntentNavigationSelection>(`/shared/intent/${result.requestId}/select`, { method: "POST", ...jsonBody({ screenId, ...target }) });
          const href = new URL(selection.path, ACCOUNT_ORIGIN);
          href.search = contextSearch(navigationContext, "li1");
          href.searchParams.set("returnTo", returnTo);
          openHref(href.href);
        } })) };
    } catch (caught) {
      authenticationFailed(caught);
      if (caught instanceof ApiClientError && ["INTENT_NAVIGATION_NOT_CONFIGURED", "INTENT_NAVIGATION_BUDGET_EXCEEDED"].includes(caught.code)) {
        setAiAvailability({ enabled: false, reason: caught.code === "INTENT_NAVIGATION_NOT_CONFIGURED" ? "未設定" : "利用上限" });
      }
      throw caught;
    }
  }
  const status = expired ? <Notice tone="info" announce actions={<Button size="sm" href={loginHref}>ログイン</Button>}>ログインの有効期限が切れました。</Notice>
    : error ? <Notice tone="danger" announce actions={<Button variant="secondary" size="sm" busy={loading} onClick={() => void refresh()}>再試行</Button>}>{error}</Notice> : null;
  if (!data) {
    if (expired && !signingIn) return <ExpiredScreen {...legal} onPrimary={() => {
      try { sessionStorage.removeItem(AUTH_ATTEMPT); } catch {}
      guard.allowUnload();
      window.location.assign(loginHref);
    }}
      secondary={<Button variant="secondary" size="lg" block busy={loading} onClick={() => void refresh()}>再試行</Button>} />;
    if (error && !signingIn) return <LoadErrorScreen {...legal} onPrimary={() => void refresh()} busy={loading}
      secondary={<Button variant="secondary" size="lg" block href={supportHref("li1")}>サポート</Button>} note={<Notice>{error}</Notice>} />;
    return <AppShellSkeleton service="li1" brandHref="/app" title="リンク" navigationLabel="リンクナビゲーション" contentWidth="wide" bodyVariant="list"
      tabs={<WorkTabs variant="sidebar" services={LISTED_SERVICES} context={context ?? {}} />}
      mobileTabs={<WorkTabs variant="mobile" services={LISTED_SERVICES} context={context ?? {}} />}
      mobileEnd={<><IconButtonSkeleton icon={<MagnifyingGlass size={20} aria-hidden="true" />} /><AccountMenuSkeleton variant="header" /></>}
      footer={<SidebarFooter accountMenu={<AccountMenuSkeleton />} />} />;
  }
  const account = data.session.account;
  const links = circle && data.circleId === circle.id ? data.links : null;
  const displayedOffset = ready ? offset : snapshot.offset;
  const viewable = circle?.permissions.includes("link.view") ?? false;
  const missingAction = circle ? missingPermissionAction(circle.permissions) : null;
  const permissionNotice = circle && missingAction
    ? <PermissionNotice missingAction={missingAction} circleName={circle.name} roleLabel={roleLabel(circle.role)} manageHref={circleHref("overview")} />
    : null;
  const docs: SidebarDocItem[] = [
    { id: "embed-guide", label: "埋め込みガイド", href: embedGuidePath(circle?.id), audience: "all" },
    { id: "mcp", label: "MCP の接続", href: "https://li1.releasekit.example.com/docs/mcp/setup.md", external: true, audience: "developer" },
  ];
  const menu = (variant: "sidebar" | "header") => <AccountMenu variant={variant} user={{ name: account.displayName, email: account.email, avatarUrl: account.avatarUrl }} theme={theme}
    version={changelog.version} onChangelog={changelog.show} docs={docs} developerMode={account.developerMode}
    onReplayOnboarding={() => setOnboardingOpen(true)}
    supportHref={supportHref("li1")} onFeedback={feedbackAvailable() ? () => setFeedbackOpen(true) : undefined}
    settingsHref={accountHref} securityHref={securityHref} integrationsHref={integrationsHref} termsHref={legal.termsHref} privacyHref={legal.privacyHref} onLogout={() => guard.confirm(() => setLogoutOpen(true))} onThemeChange={async value => {
      try { await api("/shared/theme", { method: "PUT", ...jsonBody({ theme: value }) }); if (mounted.current) { setTheme(value); applyTheme(value, true); } }
      catch (caught) { authenticationFailed(caught); throw caught; }
    }} />;
  const routeKey = context?.circleId !== undefined ? `circle:${context.circleId}`
    : context?.workId !== undefined ? `work:${context.workId}` : `unselected:${context?.source ?? ""}`;
  const workspaceSwitcher = <WorkspaceSwitcher circles={circles.map(item => ({ id: item.id, name: item.name, iconUrl: item.iconUrl, roleLabel: item.role !== "member" ? roleLabel(item.role) : undefined, workCount: item.works.length }))}
    works={circles.flatMap(item => item.works.map(value => ({ ...value, circleId: item.id })))} value={selected} noneLabel="すべての作品" onSelect={saveSelection}
    loading={contextLoading} error={contextError ?? undefined} onRetry={() => setContextAttempt(value => value + 1)} managementHref={`${ACCOUNT_ORIGIN}/app/circles${contextSearch(navigationContext, "li1")}`} />;
  const breadcrumb = (
    <>
      {circle && <span>{circle.name}<span className="topbar__sep" aria-hidden="true"> / </span></span>}
      {work && <span>{work.name}<span className="topbar__sep" aria-hidden="true"> / </span></span>}
      <span className="topbar__title">リンク</span>
    </>
  );
  const shellTitle = work ? work.name : circle ? circle.name : "リンク";
  const sortEntries = Object.entries(LINK_SORTS).filter(([value]) => !requestedWork || value !== "work" || view.sort === "work");
  const workspaceSwitch = data.session.workspaceSwitch;
  return <AppShell service="li1" brandHref="/app" onBrandClick={handleBrandClick} title={shellTitle} breadcrumb={breadcrumb} contentWidth="wide" routeKey={routeKey}
    navigationLabel="リンクナビゲーション"
    navigation={null}
    tabs={<WorkTabs variant="sidebar" services={data.session.services} context={navigationContext} inboxCount={inboxCount} />}
    mobileTabs={<WorkTabs variant="mobile" services={data.session.services} context={navigationContext} inboxCount={inboxCount} />}
    mobileEnd={<><SearchButton variant="mobile" onClick={palette.show} />{menu("header")}</>}
    onSearch={palette.show}
    workspace={workspaceSwitcher}
    footer={<SidebarFooter accountMenu={menu("sidebar")} switchAction={workspaceSwitch ? <SidebarSwitchButton {...workspaceSwitch} /> : undefined} />}
  >
    <div className="li1-page" data-stale={expired || undefined}>
      {status}
      {!context && <Notice tone="danger">作業対象を確認してください</Notice>}
      {contextError && !explicit && <Notice actions={<Button variant="secondary" size="sm" onClick={() => setContextAttempt(value => value + 1)}>再試行</Button>}>{contextError}</Notice>}
      {exportError && <Notice>{exportError}</Notice>}
      {circle && <div className="li1-mobile-context" aria-label="現在の作業対象">
        <Avatar name={work ? work.name : circle.name} src={work ? work.iconUrl : circle.iconUrl} size="sm" square />
        <span className="li1-mobile-context__text">
          <span className="li1-mobile-context__circle">{circle.name}</span>
          {work && <span className="li1-mobile-context__work"> / {work.name}</span>}
        </span>
        {work && <Button variant="ghost" size="sm" onClick={() => selectWork("")}>すべての作品</Button>}
      </div>}
      {!circle ? <>
        <PageHeading title="リンク" />
        <section className="circle-select" aria-labelledby="circle-select-title">
          <h2 id="circle-select-title" className="section-title">サークルを選択</h2>
          {circles.length > 0 ? <Surface padding={0} className="panel panel--clip">{circles.map(item => <button key={item.id} type="button" className="circle-select__option" onClick={() => void saveSelection({ circleId: item.id, workId: null }).catch(caught => showToast(errorMessage(caught), "info"))}>
            <Avatar name={item.name} src={item.iconUrl} size="md" square /><span className="circle-select__name">{item.name}</span><CaretRight size={16} aria-hidden="true" /></button>)}</Surface> : <Notice tone="info">利用できるサークルがありません</Notice>}
        </section>
      </> : <CircleLinks key={`${circle.id}:${context?.workId ?? ""}:${work?.id ?? ""}`} circle={circle} work={work} links={links} ready={ready} refetching={loading && links !== null}
        query={view.query} draftQuery={query.trim()} source={view.source} revision={revision} aiSearch={data.aiSearch} onSearch={setQuery}
        permissionNotice={permissionNotice} onSelectWork={selectWork} withoutWork={view.withoutWork}
        headingActions={viewable && <IconButton outlined className="csv-button" label="CSV で書き出す" title="CSV で書き出す" disabled={!ready || exporting} aria-busy={exporting || undefined}
          onClick={() => void exportCsv(circle)}>{exporting ? <span className="spinner" aria-hidden="true" /> : <DownloadSimple size={20} aria-hidden="true" />}</IconButton>}
        filters={viewable && <>
          <span className="link-source-segments"><Segments label="発行元" options={SOURCE_OPTIONS} value={view.source}
            onChange={value => guard.confirm(() => navigate(listPath(filterContext, { ...keptView, source: value as ListView["source"] })))} /></span>
          <span className="inline-select link-source-select">
            <Funnel size={16} className="inline-select__icon" aria-hidden="true" />
            <select aria-label="発行元で絞り込む" value={view.source}
              onChange={event => guard.confirm(() => navigate(listPath(filterContext, { ...keptView, source: event.target.value as ListView["source"] })))}>
              {SOURCE_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
            <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
          </span>
        </>}
        count={viewable && <div className="li1-count-row">
          <span className="stat-chip" role="status" title={`リンク ${data.total} 件`}>
            <span className="stat-chip__icon" aria-hidden="true"><LinkSimple size={14} /></span>
            {ready
              ? <><span className="stat-chip__val">{data.total}</span><span className="vh">件のリンク</span></>
              : <><span className="vh">読み込み中</span><span className="stat-chip__val li1-count-reserve" aria-hidden="true">{data.total}</span></>}
          </span>
          {view.withoutWork && <button type="button" className="filter-chip" aria-label="作品なしの絞り込みを解除" title="絞り込みを解除" onClick={() => selectWork("")}><Books size={14} aria-hidden="true" />作品なし<X size={14} aria-hidden="true" /></button>}
          {requestedWork && <Button variant="ghost" size="sm" aria-label="すべての作品を表示" title="すべての作品を表示" onClick={() => selectWork("")}>すべて</Button>}
          <div className="list-controls">
            {!requestedWork && circle.works.length > 0 && (
              <span className="inline-select li1-inline-select">
                <Books size={16} className="inline-select__icon" aria-hidden="true" />
                <select aria-label="作品で絞り込む" value={view.withoutWork ? NO_WORK : ""} onChange={event => selectWork(event.target.value)}>
                  <option value="">すべての作品</option>
                  <option value={NO_WORK}>作品なし</option>
                  {circle.works.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
              </span>
            )}
            <span className="inline-select li1-inline-select">
              <ArrowsDownUp size={16} className="inline-select__icon" aria-hidden="true" />
              <select aria-label="並び順" value={view.sort} onChange={event => selectSort(event.target.value as LinkSort)}>
                {sortEntries.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <CaretDown size={14} className="inline-select__caret" aria-hidden="true" />
            </span>
          </div>
        </div>}
        search={viewable && <div className="inline-search li1-search">
          <MagnifyingGlass size={16} aria-hidden="true" />
          <input className="input" type="search" maxLength={200} aria-label="リンクを検索" placeholder="検索..." value={query} onChange={event => setQuery(event.target.value)} />
          {query && <IconButton className="li1-search__clear" label="検索語を消す" title="検索語を消す" onClick={() => setQuery("")}><XCircle size={16} aria-hidden="true" /></IconButton>}
        </div>}
        pagination={(displayedOffset > 0 || data.hasNext) && <nav className="pagination" aria-label="リンクのページ" aria-busy={!ready || undefined}><IconButton label="前のページ" disabled={!ready || offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}><CaretLeft size={20} aria-hidden="true" /></IconButton>
          <span aria-current="page">{displayedOffset / PAGE_SIZE + 1}</span><IconButton label="次のページ" disabled={!ready || !data.hasNext} onClick={() => setOffset(offset + PAGE_SIZE)}><CaretRight size={20} aria-hidden="true" /></IconButton></nav>}
        onChanged={changed} onPatchSnapshot={patchSnapshot} onAuthenticationFailed={authenticationFailed} />}
    </div>
    <OnboardingTour
      service="li1"
      storageKey="arito:onboarding:v1:li1"
      steps={LI1_ONBOARDING_STEPS}
      open={onboardingOpen}
      onClose={() => setOnboardingOpen(false)}
      autoOpen={!expired}
    />
    <CommandPalette open={palette.open} onClose={palette.close} groups={GROUPS} items={[]} onSearch={searchPalette} onAiSearch={searchIntent} aiAvailability={aiAvailability} />
    <ChangelogModal open={changelog.open} onClose={changelog.close} entries={changelog.entries} currentVersion={changelog.version}
      loading={changelog.loading} error={changelog.error} empty={changelog.entries.length === 0} onRetry={changelog.retry} />
    <Li1FeedbackDialog open={feedbackOpen} account={account} onClose={() => setFeedbackOpen(false)} />
    <LogoutDialog open={logoutOpen} onClose={() => setLogoutOpen(false)} logout={async scope => {
      await api("/auth/logout", { method: "POST", ...jsonBody({ scope }) });
      try { sessionStorage.setItem(AUTH_ATTEMPT, "signed-out"); } catch {}
      navigate(`/signed-out${new URL(returnTo).search}`, { replace: true });
    }} />
  </AppShell>;
}
