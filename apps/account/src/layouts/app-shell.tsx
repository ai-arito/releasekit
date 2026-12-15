import { ActionLink } from '../components/ui';
import { Bug, CaretUpDown, ChatCircleText, GlobeHemisphereWest, Lifebuoy, Sparkle, SquaresFour, UserPlus, UsersThree } from "@phosphor-icons/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { contextSearch, getService } from "@service-arito/brand";
import { HUB_SERVICES } from "@service-arito/brand/contracts";
import {
  AccountMenu,
  AppShell as SharedAppShell,
  Button,
  LogoutDialog,
  MOBILE_SHELL_QUERY,
  OnboardingTour,
  PageBack,
  SearchButton,
  ServiceGlyph,
  SidebarFooter,
  SidebarNavigation,
  SidebarSwitchButton,
  WorkspaceSwitcher,
  useCommandPalette,
  useNavigationGuard,
  type OnboardingStep,
  type SidebarDocItem,
  type SidebarNavItem,
  type WorkspaceWork,
} from "@service-arito/ui";
import { useAuthorizedWorkContext } from "../lib/work-context";
import { createAccountNavigation } from "../lib/account-navigation";
import { AccountNavigationContext, CircleNavigationContext, PaletteContext } from "../context/navigation-context";
import { LoadingScreen, Notice } from "../components/ui";
import { AccountShellSkeleton } from "../components/account-shell-skeleton";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { WorkTabs } from "../components/service-navigation";
import { useFeedback } from "../components/feedback-button";
import { useChangelog } from "../components/changelog-button";
import { AccountPalette } from "../components/account-palette";
import { useAccount } from "../context/account-context";
import { useToast } from "../context/toast-context";
import { PAGE_SIZE, type ListPage } from "../../shared/list-page";
import { api, ApiClientError, errorMessage, jsonBody } from "../lib/api";
import { unavailableServices } from "../lib/service-access";
import { applyTheme } from "../lib/theme";
import { roleLabel } from "../lib/format";
import type { AccountBootstrap, CircleDetail, Work } from "../lib/types";
import type { SavedWorkContext, ThemeSaveResponse } from "@service-arito/brand/contracts";

const circlePages: Record<string, { name: string; label?: string; permission: string | null }> = {
  overview: { name: "サークルホーム", label: "サークルホーム", permission: null },
  works: { name: "作品一覧", label: "作品一覧", permission: "work.view" },
  members: { name: "メンバー", label: "メンバー", permission: "member.view" },
  permissions: { name: "権限", label: "権限", permission: "permission.manage" },
  integrations: { name: "API 連携", label: "API 連携", permission: "integration.manage" },
  settings: { name: "サークル設定", label: "サークル設定", permission: null },
};
const circleTabOrder = ["overview", "works", "members", "permissions", "integrations", "settings"] as const;
const ACCOUNT_ONBOARDING_STEPS: readonly OnboardingStep[] = [
  {
    title: "対象を切り替える",
    description: "左上でサークルと作品を選択",
    visual: (
      <div className="ob-vis ob-vis--switcher">
        <div className="ob-vis__bar">
          <span className="ob-vis__sq" />
          <span className="ob-vis__lines">
            <span className="ob-vis__line ob-vis__line--sm" />
            <span className="ob-vis__line ob-vis__line--lg" />
          </span>
          <CaretUpDown size={14} />
        </div>
        <div className="ob-vis__list">
          <div className="ob-vis__row is-active"><span className="vdot vdot--sm vdot--active" /><span className="ob-vis__line ob-vis__line--md" /></div>
          <div className="ob-vis__row"><span className="vdot vdot--sm vdot--empty" /><span className="ob-vis__line ob-vis__line--sm" /></div>
        </div>
      </div>
    ),
  },
  {
    title: "4 ツールへすぐ移動",
    description: "リンク・バナー・更新履歴・エラー監視",
    visual: (
      <div className="ob-vis ob-vis--grid">
        {HUB_SERVICES.map((id) => (
          <div key={id} className="ob-vis__tile">
            <ServiceGlyph icon={getService(id).icon} size={18} />
            <span className="vdot vdot--sm vdot--active" />
          </div>
        ))}
      </div>
    ),
  },
  {
    title: "言語とメンバー管理",
    description: "多言語はバナー・更新履歴から、招待はメンバーから",
    visual: (
      <div className="ob-vis ob-vis--team">
        <div className="ob-vis__pills">
          <span className="ob-vis__pill is-active"><GlobeHemisphereWest size={13} />JA</span>
          <span className="ob-vis__pill">EN</span>
          <span className="ob-vis__pill">+</span>
        </div>
        <div className="ob-vis__avatars">
          <span className="ob-vis__av"><UsersThree size={13} /></span>
          <span className="ob-vis__av" />
          <span className="ob-vis__av ob-vis__av--add"><UserPlus size={13} /></span>
        </div>
      </div>
    ),
  },
];
const accountTabs: readonly { id: string; label: string; path: string }[] = [
  { id: "profile", label: "プロフィール", path: "/app/account/profile" },
  { id: "security", label: "ログインとセキュリティ", path: "/app/account/security" },
  { id: "integrations", label: "許可したアプリ", path: "/app/account/integrations" },
];
const accountPages: Record<string, string> = {
  "/app": "概要",
  "/app/links": "リンク",
  "/app/banners": "バナー",
  "/app/changelogs": "更新履歴",
  "/app/clip": "エラー監視",
  "/app/circles": "サークル",
  "/app/account/profile": "プロフィール",
  "/app/account/security": "ログインとセキュリティ",
  "/app/account/integrations": "許可したアプリ",
  "/app/support": "サポート",
};
const ACCOUNT_DOCS: readonly SidebarDocItem[] = [
  { id: "ai-search", label: "AI 検索について", href: "/docs/ai-search", external: true, audience: "all" },
  { id: "integrations", label: "API 連携ガイド", href: "/docs/integrations/setup.md", external: true, audience: "developer" },
];

function documentTitle(pathname: string, circleName: string | null, workName: string | null) {
  const normalized = pathname.replace(/(.)\/$/u, "$1");
  if (normalized === "/app/links") {
    return workName ? `${workName} · リンク` : circleName ? `リンク · ${circleName}` : "リンク";
  }
  if (normalized === "/app/banners") {
    return workName ? `${workName} · バナー` : circleName ? `バナー · ${circleName}` : "バナー";
  }
  if (normalized === "/app/changelogs") {
    return workName ? `${workName} · 更新履歴` : circleName ? `更新履歴 · ${circleName}` : "更新履歴";
  }
  if (normalized === "/app/clip" || normalized.startsWith("/app/clip/")) {
    const clipPage = /^\/app\/clip\/projects\/[^/]+\/feedback\/[^/]+/u.test(normalized)
      ? "フィードバック詳細"
      : /^\/app\/clip\/projects\/[^/]+\/feedback/u.test(normalized)
        ? "フィードバック"
        : /^\/app\/clip\/projects\/[^/]+\/issues\/[^/]+/u.test(normalized)
          ? "エラー詳細"
          : /^\/app\/clip\/projects\/[^/]+\/issues/u.test(normalized)
            ? "エラー"
            : /^\/app\/clip\/projects\/[^/]+\/setup/u.test(normalized)
              ? "セットアップ"
              : "エラー監視";
    return workName ? `${workName} · ${clipPage}` : circleName ? `${clipPage} · ${circleName}` : clipPage;
  }
  const route = /^\/app\/circles\/[^/]+(?:\/([a-z]+)(\/[^/]+)?)?$/.exec(normalized);
  if (!route) {
    if (normalized === "/app" && circleName) return `概要 · ${circleName}`;
    return accountPages[normalized];
  }
  const page = route[2] ? workName ?? "作品ホーム" : route[1] ? circlePages[route[1]]?.name : "サークルホーム";
  return page && circleName ? `${page} · ${circleName}` : page;
}

async function loadWorkspacePage(circleId: string, offset: number, signal: AbortSignal) {
  const page = await api<ListPage<Work>>(`/circles/${circleId}/works?offset=${offset}`, { signal }).catch(error => {
    if (error instanceof ApiClientError && error.status === 403) throw new Error("作品の閲覧権限なし");
    throw error;
  });
  return { items: page.items.map(work => ({ ...work, circleId })), total: page.total, pageSize: PAGE_SIZE };
}

const PageOutlet = memo(Outlet);

function useSelectedCircle(bootstrap: AccountBootstrap, selectionId: string | undefined | null, inCircle: boolean) {
  const { selectedCircle, circles } = bootstrap;
  // A bootstrap is authoritative once, not a cache to reuse on a later return to this ID.
  const [state, setState] = useState<{
    circles: AccountBootstrap["circles"];
    id: string | undefined;
    inCircle: boolean;
    detail: CircleDetail | null;
    error: string | null;
  }>(() => ({
    circles, id: selectionId === null ? selectedCircle?.id : selectionId, inCircle,
    detail: selectionId === null || selectedCircle?.id === selectionId ? selectedCircle : null,
    error: null,
  }));
  const prepared = useRef<{ circles: AccountBootstrap["circles"]; detail: CircleDetail } | null>(null);
  const id = selectionId === null ? (state.circles === circles ? state.id : selectedCircle?.id) : selectionId;
  if (state.circles !== circles || state.id !== id || state.inCircle !== inCircle) {
    const fresh = state.circles !== circles;
    const leaving = !fresh && state.id === id && !inCircle;
    const detail = fresh && selectedCircle?.id === id ? selectedCircle : leaving ? state.detail : null;
    setState({ circles, id, inCircle, detail, error: null });
  }
  useEffect(() => {
    const next = prepared.current;
    prepared.current = null;
    if (!id || state.detail || state.error) return;
    if (next?.circles === circles && next.detail.id === id) {
      setState({ ...state, detail: next.detail });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void api<CircleDetail>(`/circles/${id}`, { signal }).then(detail => {
      if (!signal.aborted) setState(current => current === state ? { ...state, detail } : current);
    }).catch(caught => {
      if (!signal.aborted) setState(current => current === state ? { ...state, error: errorMessage(caught) } : current);
    });
    return () => controller.abort();
  }, [state, circles, id]);
  const current = state.id === selectionId && state.circles === circles && state.inCircle === inCircle;
  return { knownCircle: current ? state.detail : null, permissionsError: current ? state.error : null, prepared };
}

export function AppShell() {
  const { snapshot, bootstrap, refresh, patchUser, logout } = useAccount();
  const navigate = useNavigate();
  const location = useLocation();
  const support = location.pathname === "/app/support";
  const { showToast } = useToast();
  const { confirm } = useNavigationGuard();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" && window.matchMedia(MOBILE_SHELL_QUERY).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(MOBILE_SHELL_QUERY);
    const update = () => setIsMobile(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);

  const selection = useAuthorizedWorkContext(bootstrap);
  const selectedCircleId = selection && !selection.error && snapshot.circles.some(item => item.id === selection.context.circleId) ? selection.context.circleId : undefined;
  const changelog = useChangelog();
  const feedback = useFeedback({ name: snapshot.user.displayName, email: snapshot.user.email });

  const { knownCircle, permissionsError, prepared } = useSelectedCircle(
    bootstrap, selection ? selectedCircleId : null, /^\/app\/circles\/[^/]+/.test(location.pathname),
  );
  const selectedAllowed = knownCircle?.permissions ?? null;
  const settled = selection !== null && (selection.error !== null || !selectedCircleId || selectedAllowed !== null || permissionsError !== null);
  const [shown, setShown] = useState<{ selection: NonNullable<typeof selection>; allowed: string[] | null } | null>(() =>
    settled && selection ? { selection, allowed: selectedAllowed } : null,
  );
  if (settled && (shown?.selection !== selection || shown.allowed !== selectedAllowed)) setShown({ selection, allowed: selectedAllowed });
  const ready = settled && shown !== null && shown.selection === selection;
  const context = shown && !shown.selection.error ? shown.selection.context : null;
  const navigation = useMemo(() => createAccountNavigation(location, context), [location, context]);
  const { href, returnTo } = navigation;
  const currentCircle = snapshot.circles.find(item => item.id === context?.circleId) ?? null;
  const currentWork = currentCircle ? shown?.selection.work : null;
  const base = currentCircle ? `/app/circles/${currentCircle.id}` : null;
  const contextCircleId = currentCircle?.id;
  const palette = useCommandPalette(Boolean(shown && !shown.selection.error));
  useEffect(() => { palette.close(); }, [location.pathname, location.search]);
  const allowed = shown?.allowed ?? null;
  const circleNavigation = useMemo(() => ({ known: knownCircle, work: currentWork ?? null }), [knownCircle, currentWork]);
  const unavailable = currentCircle && allowed ? unavailableServices(currentCircle.name, allowed) : undefined;
  const switcherWorks: WorkspaceWork[] = currentWork && contextCircleId
    ? [{ ...currentWork, circleId: contextCircleId }] : [];
  const normalizedPath = location.pathname.replace(/\/$/u, "");
  const isLinks = normalizedPath === "/app/links";
  const isBanners = normalizedPath === "/app/banners";
  const isChangelogs = normalizedPath === "/app/changelogs";
  const isClip = normalizedPath === "/app/clip" || normalizedPath.startsWith("/app/clip/");
  const clipRouteMatch = /^\/app\/clip\/projects\/([^/]+)(?:\/(issues|feedback|setup))?(?:\/([^/]+))?$/u.exec(normalizedPath);
  const clipProjectId = clipRouteMatch?.[1];
  const clipSection = clipRouteMatch?.[2];
  const isIntegratedService = isLinks || isBanners || isChangelogs || isClip;
  const value: SavedWorkContext = currentCircle ? { circleId: currentCircle.id, workId: currentWork?.id ?? null } : null;
  async function selectWorkspace(next: NonNullable<SavedWorkContext>) {
    if (!shown) throw new Error("作業対象を確認しています。");
    await new Promise<void>((resolve, reject) => confirm(resolve, () => reject(new Error("変更を保持しました。"))));
    let checked: CircleDetail | null = null;
    let path = isLinks
      ? "/app/links"
      : isBanners
        ? "/app/banners"
        : isChangelogs
          ? "/app/changelogs"
          : isClip
            ? next.workId
              ? `/app/clip/projects/${next.workId}/${clipSection === "setup" ? "setup" : clipSection === "feedback" ? "feedback" : "issues"}`
              : "/app/clip"
            : `/app/circles/${next.circleId}`;
    if (!isIntegratedService && next.workId) path += `/works/${next.workId}`;
    else if (!isIntegratedService) {
      const pageKey = /^\/app\/circles\/[^/]+\/([a-z]+)\/?$/.exec(location.pathname)?.[1];
      const page = pageKey ? circlePages[pageKey] : undefined;
      if (pageKey && page) {
        if (page.permission && next.circleId !== knownCircle?.id) {
          checked = await api<CircleDetail>(`/circles/${next.circleId}`);
        }
        if (!page.permission || (checked ?? knownCircle)?.permissions.includes(page.permission)) path += `/${pageKey}`;
      }
    }
    await shown.selection.save(next);
    if (checked) prepared.current = { circles: bootstrap.circles, detail: checked };
    const target = { circleId: next.circleId, workId: next.workId ?? undefined };
    navigate(isIntegratedService ? path + contextSearch(target, "account") : createAccountNavigation(location, target).href(path));
  }
  const switcher = <WorkspaceSwitcher circles={snapshot.circles.map(item => ({ id: item.id, name: item.name, iconUrl: item.iconUrl, roleLabel: item.role !== "member" ? roleLabel(item.role) : undefined, workCount: item.workCount ?? undefined }))} works={switcherWorks} value={value} noneLabel="サークル全体" loadPage={loadWorkspacePage} onSelect={selectWorkspace} managementHref="/app/circles" />;

  const developerMode = snapshot.user.developerMode;

  const workRouteMatch = /^\/app\/circles\/[^/]+\/works\/([^/]+)$/.exec(normalizedPath);
  const accountSection = /^\/app\/account\/(profile|security|integrations)$/.exec(normalizedPath)?.[1];
  const circleSection = base
    ? normalizedPath === base ? "overview" : new RegExp(`^/app/circles/[^/]+/(${circleTabOrder.join("|")})$`).exec(normalizedPath)?.[1]
    : undefined;

  const circleMgmtItems: SidebarNavItem[] = useMemo(() => {
    const items: SidebarNavItem[] = [];
    if (base && allowed) {
      for (const id of circleTabOrder) {
        const page = circlePages[id];
        if (!page || (page.permission !== null && !allowed.includes(page.permission))) continue;
        if (id === "integrations" && !developerMode && circleSection !== "integrations") continue;
        items.push({
          id,
          label: page.label ?? page.name,
          href: href(id === "overview" ? base : `${base}/${id}`),
          active: !isIntegratedService && !accountSection && !support && !workRouteMatch && circleSection === id,
        });
      }
    } else if (normalizedPath === "/app/circles") {
      items.push({ id: "circles", label: "すべてのサークル", href: href("/app/circles"), active: true });
    }
    return items;
  }, [base, allowed, developerMode, circleSection, href, isIntegratedService, accountSection, support, workRouteMatch, normalizedPath]);

  const workHomeItem: SidebarNavItem | null = !support && !accountSection && currentWork && base
    ? {
      id: "work-home",
      label: "作品ホーム",
      href: href(`${base}/works/${currentWork.id}`),
      active: !isIntegratedService && Boolean(workRouteMatch && workRouteMatch[1] === currentWork.id),
    }
    : null;

  const subNavItems: SidebarNavItem[] = (() => {
    if (isClip) {
      if (clipProjectId) {
        const clipBase = `/app/clip/projects/${clipProjectId}`;
        return [
          {
            id: "clip-issues",
            label: "エラー",
            icon: <Bug size={18} aria-hidden="true" />,
            href: `${clipBase}/issues`,
            active: clipSection === "issues" || !clipSection,
          },
          {
            id: "clip-feedback",
            label: "フィードバック",
            icon: <ChatCircleText size={18} aria-hidden="true" />,
            href: `${clipBase}/feedback`,
            active: clipSection === "feedback",
          },
          {
            id: "clip-setup",
            label: "セットアップ",
            icon: <Sparkle size={18} aria-hidden="true" />,
            href: `${clipBase}/setup`,
            active: clipSection === "setup",
          },
        ];
      }
      return [
        {
          id: "clip-works",
          label: "作品を選択",
          icon: <SquaresFour size={18} aria-hidden="true" />,
          href: "/app/clip?view=all",
          active: true,
        },
      ];
    }
    if (isIntegratedService) return [];
    if (support) {
      return [
        { id: "faq", label: "よくある質問", href: `/app/support${location.search}`, active: location.hash !== "#contact" },
        { id: "contact", label: "お問い合わせ", href: `/app/support${location.search}#contact`, active: location.hash === "#contact" },
      ];
    }
    if (accountSection) {
      return accountTabs.map(tab => ({
        id: tab.id,
        label: tab.label,
        href: href(tab.path),
        active: accountSection === tab.id,
      }));
    }
    return circleMgmtItems;
  })();

  const hasActiveSub = (!isIntegratedService && Boolean(workHomeItem?.active)) || subNavItems.some(item => item.active);
  const renderSidebarLink = (item: SidebarNavItem, { href: linkHref, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <Link {...props} to={linkHref ?? item.href} />
  );
  const inlineWorkHome = !isIntegratedService ? workHomeItem : null;
  const subNavigation = (inlineWorkHome || subNavItems.length > 0) ? (
    <>
      {inlineWorkHome && (
        <SidebarNavigation items={[inlineWorkHome]} renderLink={renderSidebarLink} />
      )}
      {inlineWorkHome && subNavItems.length > 0 ? (
        <div role="group" aria-labelledby="sidebar-circle-mgmt">
          <div id="sidebar-circle-mgmt" className="side-sub-group__label">サークル管理</div>
          <SidebarNavigation items={subNavItems} renderLink={renderSidebarLink} />
        </div>
      ) : subNavItems.length > 0 ? (
        <SidebarNavigation items={subNavItems} renderLink={renderSidebarLink} />
      ) : null}
    </>
  ) : undefined;
  const persistentScopeNav = isIntegratedService && (workHomeItem || circleMgmtItems.length > 0) ? (
    <div className="side-mgmt-group" role="group" aria-labelledby="sidebar-persistent-mgmt">
      <div id="sidebar-persistent-mgmt" className="side-sub-group__label">サークル・作品</div>
      {workHomeItem && <SidebarNavigation items={[workHomeItem]} renderLink={renderSidebarLink} />}
      {circleMgmtItems.length > 0 && <SidebarNavigation items={circleMgmtItems} renderLink={renderSidebarLink} />}
    </div>
  ) : null;

  const pageTitleText = documentTitle(location.pathname, currentCircle?.name ?? null, currentWork?.name ?? null);
  const breadcrumb = (() => {
    if (support) return <span className="topbar__title" aria-current="page">サポート</span>;
    const normalizedCrumb = location.pathname.replace(/(.)\/$/u, "$1");
    if (normalizedCrumb === "/app/links") {
      return (
        <>
          {currentCircle && base && (
            <span><Link to={href(base)}>{currentCircle.name}</Link><span className="topbar__sep" aria-hidden="true"> / </span></span>
          )}
          {currentWork && base && (
            <span><Link to={href(`${base}/works/${currentWork.id}`)}>{currentWork.name}</Link><span className="topbar__sep" aria-hidden="true"> / </span></span>
          )}
          <span className="topbar__title" aria-current="page">リンク</span>
        </>
      );
    }
    if (normalizedCrumb === "/app/banners") {
      return (
        <>
          {currentCircle && base && (
            <span><Link to={href(base)}>{currentCircle.name}</Link><span className="topbar__sep" aria-hidden="true"> / </span></span>
          )}
          {currentWork && base ? (
            <span><Link to={href(`${base}/works/${currentWork.id}`)}>{currentWork.name}</Link><span className="topbar__sep" aria-hidden="true"> / </span></span>
          ) : currentCircle ? (
            <span>サークル共通<span className="topbar__sep" aria-hidden="true"> / </span></span>
          ) : null}
          <span className="topbar__title" aria-current="page">バナー</span>
        </>
      );
    }
    if (normalizedCrumb === "/app/changelogs") {
      return (
        <>
          {currentCircle && base && (
            <span><Link to={href(base)}>{currentCircle.name}</Link><span className="topbar__sep" aria-hidden="true"> / </span></span>
          )}
          {currentWork && base && (
            <span><Link to={href(`${base}/works/${currentWork.id}`)}>{currentWork.name}</Link><span className="topbar__sep" aria-hidden="true"> / </span></span>
          )}
          <span className="topbar__title" aria-current="page">更新履歴</span>
        </>
      );
    }
    if (normalizedCrumb === "/app/clip" || normalizedCrumb.startsWith("/app/clip/")) {
      const clipLeaf = /^\/app\/clip\/projects\/[^/]+\/feedback\/[^/]+/u.test(normalizedCrumb)
        ? "フィードバック詳細"
        : /^\/app\/clip\/projects\/[^/]+\/feedback/u.test(normalizedCrumb)
          ? "フィードバック"
          : /^\/app\/clip\/projects\/[^/]+\/issues\/[^/]+/u.test(normalizedCrumb)
            ? "エラー詳細"
            : /^\/app\/clip\/projects\/[^/]+\/issues/u.test(normalizedCrumb)
              ? "エラー"
              : /^\/app\/clip\/projects\/[^/]+\/setup/u.test(normalizedCrumb)
                ? "セットアップ"
                : "エラー監視";
      return (
        <>
          {currentCircle && base && (
            <span><Link to={href(base)}>{currentCircle.name}</Link><span className="topbar__sep" aria-hidden="true"> / </span></span>
          )}
          {currentWork && base && (
            <span><Link to={href(`${base}/works/${currentWork.id}`)}>{currentWork.name}</Link><span className="topbar__sep" aria-hidden="true"> / </span></span>
          )}
          <span className="topbar__title" aria-current="page">{clipLeaf}</span>
        </>
      );
    }
    if (/^\/app\/account\/(profile|security|integrations)$/.test(normalizedCrumb)) {
      return (
        <>
          <span>アカウント<span className="topbar__sep" aria-hidden="true"> / </span></span>
          <span className="topbar__title" aria-current="page">{accountPages[normalizedCrumb] ?? "プロフィール"}</span>
        </>
      );
    }
    const route = /^\/app\/circles\/[^/]+(?:\/([a-z]+)(\/[^/]+)?)?$/.exec(normalizedCrumb);
    if (!route) {
      return <span className="topbar__title" aria-current="page">{accountPages[normalizedCrumb] ?? "概要"}</span>;
    }
    if (route[2] && currentCircle && base) {
      return (
        <>
          <span><Link to={href(base)}>{currentCircle.name}</Link><span className="topbar__sep" aria-hidden="true"> / </span></span>
          <span><Link to={href(`${base}/works`)}>作品一覧</Link><span className="topbar__sep" aria-hidden="true"> / </span></span>
          <span className="topbar__title" aria-current="page">{currentWork?.name ?? "作品ホーム"}</span>
        </>
      );
    }
    const leaf = route[1] ? circlePages[route[1]]?.name ?? "サークルホーム" : "サークルホーム";
    return (
      <>
        {currentCircle && base && (
          <span>
            {route[1] ? <Link to={href(base)}>{currentCircle.name}</Link> : currentCircle.name}
            <span className="topbar__sep" aria-hidden="true"> / </span>
          </span>
        )}
        <span className="topbar__title" aria-current="page">{leaf}</span>
      </>
    );
  })();

  const handleBrandClick = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    navigate(href("/app"));
  }, [href, navigate]);

  const accountMenu = (variant: "sidebar" | "header") => <AccountMenu
    variant={variant}
    version={changelog.version}
    onChangelog={changelog.show}
    docs={ACCOUNT_DOCS}
    developerMode={developerMode}
    onReplayOnboarding={() => setOnboardingOpen(true)}
    supportHref="/app/support?from=account"
    onFeedback={feedback.show}
    user={{ name: snapshot.user.displayName, email: snapshot.user.email, avatarUrl: snapshot.user.avatarUrl }}
    theme={snapshot.user.theme}
    settingsHref={href("/app/account/profile")}
    securityHref={href("/app/account/security")}
    integrationsHref={href("/app/account/integrations")}
    termsHref="/terms"
    privacyHref="/privacy"
    legalExtra={<Link to="/tokushoho">特定商取引法に基づく表記</Link>}
    onLogout={() => confirm(() => setLogoutOpen(true))}
    onThemeChange={async theme => {
      const previous = snapshot.user.theme;
      applyTheme(theme);
      patchUser({ theme });
      try {
        const result = await api<ThemeSaveResponse>("/account/me", { method: "PATCH", ...jsonBody({ theme }) });
        applyTheme(result.theme);
        patchUser({ theme: result.theme });
      } catch (error) {
        applyTheme(previous);
        patchUser({ theme: previous });
        throw error;
      }
    }}
  />;

  const workspaceSwitchAction = bootstrap.workspaceSwitch
    ? <SidebarSwitchButton {...bootstrap.workspaceSwitch} />
    : undefined;

  if (!shown && !support) return <><AccountShellSkeleton label="作業対象を確認しています" />{feedback.dialog}</>;
  return <AccountNavigationContext.Provider value={navigation}><CircleNavigationContext.Provider value={circleNavigation}><PaletteContext.Provider value={palette.show}>
    <SharedAppShell
      service="account"
      brandHref={href("/app")}
      onBrandClick={handleBrandClick}
      routeKey={location.pathname + location.search + location.hash}
      title={pageTitleText}
      breadcrumb={breadcrumb}
      contentWidth={isBanners || isLinks || isChangelogs || (isClip && clipSection !== "setup") ? "wide" : "narrow"}
      navigation={isMobile ? ((subNavigation || persistentScopeNav) ? <>{subNavigation}{persistentScopeNav}</> : null) : persistentScopeNav}
      mobileEnd={<><SearchButton variant="mobile" onClick={palette.show} />{accountMenu("header")}</>}
      onSearch={palette.show}
      footer={<SidebarFooter accountMenu={accountMenu("sidebar")} switchAction={workspaceSwitchAction} />}
      workspace={support ? <span className="support-context"><Lifebuoy size={20} aria-hidden="true" />サポート</span> : switcher}
      tabs={isMobile ? undefined : <WorkTabs current={isChangelogs ? "logset" : isBanners ? "banner" : isLinks ? "li1" : isClip ? "clip" : "account"} variant="sidebar" context={context ?? {}} unavailable={unavailable} onUnavailableSelect={(_, reason) => showToast(reason, "info")} subNavigation={subNavigation} hasActiveChild={hasActiveSub} />}
      mobileTabs={<WorkTabs current={isChangelogs ? "logset" : isBanners ? "banner" : isLinks ? "li1" : isClip ? "clip" : "account"} variant="mobile" context={context ?? {}} unavailable={unavailable} onUnavailableSelect={(_, reason) => showToast(reason, "info")} />}
    >
      {returnTo ? (
        <PageBack href={returnTo.href} label={returnTo.name} />
      ) : accountSection && currentCircle && base ? (
        <PageBack href={href(currentWork ? `${base}/works/${currentWork.id}` : base)} label={currentWork ? currentWork.name : currentCircle.name} />
      ) : null}
      {permissionsError && <Notice announce tone="danger" actions={<Button variant="secondary" size="sm" onClick={() => void refresh()}>再試行</Button>}>{permissionsError}</Notice>}
      {support ? <PageOutlet /> : permissionsError ? null : !ready ? <LoadingScreen label="作業対象を確認しています" /> : selection.error ? <Notice announce tone="danger" actions={<><Button variant="secondary" size="sm" onClick={() => void refresh()}>再試行</Button><ActionLink variant={"ghost"} size={"sm"} to="/app/circles">すべてのサークル</ActionLink></>}>{selection.error.message}</Notice> : <PageOutlet />}
    </SharedAppShell>
    <AccountPalette open={palette.open} onClose={palette.close} context={value} />
    <LogoutDialog open={logoutOpen} onClose={() => setLogoutOpen(false)} logout={logout} />
    <OnboardingTour
      service="account"
      steps={ACCOUNT_ONBOARDING_STEPS}
      open={onboardingOpen}
      onClose={() => setOnboardingOpen(false)}
      autoOpen={!support && ready && !selection.error}
    />
    {feedback.dialog}{changelog.dialog}
  </PaletteContext.Provider></CircleNavigationContext.Provider></AccountNavigationContext.Provider>;
}
