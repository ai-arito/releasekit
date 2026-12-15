import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from './primitives.js';
import { Spinner } from '@astryxdesign/core/Spinner';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEventHandler,
  type ReactNode,
} from "react";
import {
  pageTitle,
  MOBILE_SHELL_QUERY,
  type ServiceId,
} from "@service-arito/brand";
import { Brand } from "./primitives.js";
import { Skeleton } from "./feedback.js";
import { SearchButton } from "./sidebar.js";
import { useSeenToastDismissal } from "./toast.js";
import { List, MagnifyingGlass, SidebarSimple, X } from "@phosphor-icons/react";
import { lockPageScroll } from "./overlays.js";
import { SidebarCollapsedContext } from "./sidebar-context.js";
export { MOBILE_SHELL_QUERY };

const SIDEBAR_COLLAPSED_KEY = "arito:sidebar-collapsed";

function readCollapsed(defaultCollapsed = false): boolean {
  try {
    if (typeof window === "undefined") return defaultCollapsed;
    const stored = window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
    if (stored === "1") return true;
    if (stored === "0") return false;
    return defaultCollapsed;
  } catch {
    return defaultCollapsed;
  }
}

function writeCollapsed(value: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, value ? "1" : "0");
  } catch {
    /* ignore storage failures */
  }
}

export type AppShellSkeletonBodyVariant =
  | "list"
  | "grid"
  | "detail"
  | "form"
  | "spinner";

/** `AppShellSkeleton` に渡せるのは、読み込み前から決まっている枠の部品だけ。 */
export type AppShellSkeletonProps = Pick<
  AppShellProps,
  | "service"
  | "services"
  | "mobileServices"
  | "tabs"
  | "mobileTabs"
  | "brand"
  | "brandHref"
  | "onBrandClick"
  | "mobileBrand"
  | "defaultCollapsed"
  | "autoCollapseSidebar"
  | "productLabel"
  | "navigationLabel"
  | "mainClassName"
  | "contentWidth"
  | "breadcrumb"
  | "mobileEnd"
  | "headerEnd"
> & {
  /** 読み上げ用の状態名。画面には出さない。 */
  label?: string;
  /**
   * 本文の見出し。文字を渡すとその見出しを、省略すると同じ高さの見出しの枠を出す。
   * null は見出しを出さない（読み込み後の最初の表示も見出しのない画面のとき）。
   */
  title?: string | null;
  /**
   * サイドバー下部。`SidebarFooter` に `accountMenu={<AccountMenuSkeleton />}` を渡したものを置くと、読み込み後と同じ大きさになる。
   * 省略すると、サポート・アカウント・規約の行と同じ大きさの枠を出す。
   */
  footer?: ReactNode;
  /**
   * 本文領域の共通スケルトン形状。
   * - "list": 一覧・テーブル向け行スケルトン（既定）
   * - "grid": バナー等のカードグリッド向け
   * - "detail": 概要・詳細向け
   * - "form": 設定フォーム向け
   * - "spinner": 従来の最小スピナー（特殊画面向け）
   */
  bodyVariant?: AppShellSkeletonBodyVariant;
  /** list / grid / form で描画する仮行数・カード数（既定: list=5, grid=6, form=4） */
  rows?: number;
  /** サービス固有のスケルトン本文を直接差し込む場合に使用（指定時は bodyVariant より優先） */
  body?: ReactNode;
};

function renderSkeletonBody(variant: AppShellSkeletonBodyVariant, rows?: number): ReactNode {
  if (variant === "grid") {
    const count = Math.max(1, rows ?? 6);
    return (
      <div className="skel-grid" aria-hidden="true">
        {Array.from({ length: count }, (_, index) => (
          <Skeleton key={index} variant="card" />
        ))}
      </div>
    );
  }
  if (variant === "detail") {
    return (
      <div className="skel-stack" aria-hidden="true">
        <Skeleton variant="card" height={140} />
        <div className="grid-2">
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      </div>
    );
  }
  if (variant === "form") {
    const count = Math.max(1, rows ?? 4);
    return (
      <div className="panel panel__body skel-stack" aria-hidden="true">
        {Array.from({ length: count }, (_, index) => (
          <div key={index} className="field">
            <Skeleton variant="text" width="6em" />
            <Skeleton variant="block" />
          </div>
        ))}
      </div>
    );
  }
  const count = Math.max(1, rows ?? 5);
  return (
    <div className="skel-stack" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <Skeleton key={index} variant="row" />
      ))}
    </div>
  );
}

/**
 * アカウントや作業対象が届く前に出す、AppShell と同じ枠組み（サイドバー・上部バー・見出し・本文の位置）。
 * 届いたら同じ props で AppShell に置き換えると、ナビゲーションと作業対象の中身が入るだけで、本文の位置は変わらない。
 */
export function AppShellSkeleton({
  label = "読み込み中",
  title,
  footer,
  bodyVariant = "list",
  rows,
  body,
  ...shell
}: AppShellSkeletonProps) {
  return (
    <AppShell
      {...shell}
      pending
      navigation={null}
      workspace={
        <div className="switcher" aria-hidden="true">
          <span className="switcher__trigger switcher__card">
            <span className="avatar-placeholder" />
            <span className="switcher__text">
              <span className="switcher__cap"><span className="skel skel--text">{"\u00a0"}</span></span>
              <span className="switcher__val"><span className="skel skel--text">{"\u00a0"}</span></span>
            </span>
          </span>
        </div>
      }
      footer={footer ?? <SidebarFooterSkeleton />}
    >
      {title !== null && (
        <div className="page-head">
          <div className="page-head__title">
            {title === undefined
              ? <Heading level={1} aria-hidden="true"><span className="skel skel--heading">{"\u00a0"}</span></Heading>
              : <Heading level={1}>{title}</Heading>}
          </div>
        </div>
      )}
      {body !== undefined ? (
        <div role="status" aria-busy="true">
          <span className="vh">{label}</span>
          <div aria-hidden="true">{body}</div>
        </div>
      ) : bodyVariant === "spinner" ? (
        <div className="shell-loading" role="status" aria-busy="true">
          <Spinner className="spinner" aria-hidden="true" />
          <span className="vh">{label}</span>
        </div>
      ) : (
        <div role="status" aria-busy="true">
          <span className="vh">{label}</span>
          {renderSkeletonBody(bodyVariant, rows)}
        </div>
      )}
    </AppShell>
  );
}
/**
 * アイコンだけのボタン（モバイル上部の検索など）と同じ大きさの、読み込み中の枠。押せない。
 */
export function IconButtonSkeleton({ icon }: { icon?: ReactNode }) {
  return (
    <span className="icon-btn" aria-hidden="true">
      {icon}
    </span>
  );
}
/** `AccountMenu` と同じ大きさの、利用者が届く前の枠。`variant` も AccountMenu と同じ。 */
export function AccountMenuSkeleton({ variant = "sidebar" }: { variant?: "sidebar" | "header" }) {
  if (variant === "header")
    return (
      <span className="icon-btn" aria-hidden="true">
        <span className="avatar-placeholder" />
      </span>
    );
  return (
    <span className="me" aria-hidden="true">
      <span className="avatar-placeholder" />
      <span className="me__text">
        <span className="me__name"><span className="skel skel--text">{"\u00a0"}</span></span>
        <span className="me__mail"><span className="skel skel--text">{"\u00a0"}</span></span>
      </span>
    </span>
  );
}
/** `SidebarFooter`（アカウント行）と同じ大きさの枠。 */
function SidebarFooterSkeleton() {
  return (
    <div className="sidefoot" aria-hidden="true">
      <AccountMenuSkeleton />
    </div>
  );
}
export type AppShellProps = {
  service: ServiceId;
  navigation: ReactNode;
  children: ReactNode;
  /** Optional legacy rail slot. Unified sidebar uses `tabs` (`WorkTabs variant="sidebar"`). */
  services?: ReactNode;
  /** Optional mobile bottom service bar fallback when `mobileTabs` is not provided. */
  mobileServices?: ReactNode;
  /** Unified sidebar service list (`WorkTabs variant="sidebar"` with optional inline sub-navigation). */
  tabs?: ReactNode;
  /** Optional supplementary navigation rendered between `tabs` and `SidebarFooter` in desktop sidebar and mobile drawer. */
  extraNav?: ReactNode;
  /** Fixed mobile bottom bar (`WorkTabs variant="mobile"`). */
  mobileTabs?: ReactNode;
  /** `WorkspaceSwitcher` rendered at the top of the unified sidebar and mobile drawer. */
  workspace?: ReactNode;
  /** `SidebarFooter` rendered at the bottom of the unified sidebar and mobile drawer. */
  footer?: ReactNode;
  /** The right side of the mobile header (search and account). */
  mobileEnd?: ReactNode;
  /** Optional right-side desktop topbar controls after the search button. */
  headerEnd?: ReactNode;
  brand?: ReactNode;
  /** 左上ロゴ・モバイルヘッダロゴの遷移先（既定 "/app"）。 */
  brandHref?: string;
  /** 左上ロゴクリック時のカスタムハンドラ（SPA ルーター遷移向け）。 */
  onBrandClick?: MouseEventHandler<HTMLAnchorElement>;
  mobileBrand?: ReactNode;
  /** Overrides the displayed brand label and document title suffix when omitted from the standard `ServiceId` catalog. */
  productLabel?: string;
  routeKey?: string;
  title?: string;
  /** Breadcrumb shown in the slim desktop topbar next to the collapse toggle. */
  breadcrumb?: ReactNode;
  /** Canvas width profile: `"wide"` (1440px centered) for lists/grids, `"narrow"` (960px centered) for forms/settings. */
  contentWidth?: "wide" | "narrow";
  /** Allow collapsing the desktop sidebar to 60px mini icon bar (`[` shortcut). Defaults to true. */
  collapsible?: boolean;
  /** Initial desktop sidebar collapse state when no `localStorage["arito:sidebar-collapsed"]` value is saved. */
  defaultCollapsed?: boolean;
  /**
   * Automatically collapses the desktop sidebar to the 60px mini icon bar while `true`
   * without overwriting `localStorage["arito:sidebar-collapsed"]`. Users can still temporarily
   * toggle the sidebar via the toggle button or `[` shortcut on that route, and the persisted
   * user preference (`localStorage` or `defaultCollapsed`) is restored when `autoCollapseSidebar`
   * returns to `false` or `undefined`.
   */
  autoCollapseSidebar?: boolean;
  navigationLabel?: string;
  mainClassName?: string;
  contextBar?: ReactNode;
  /** Opens the command palette. Given, the desktop topbar shows the search control and the drawer a search row. */
  onSearch?: () => void;
  /** 読み込み中の枠（AppShellSkeleton が使う）。上部バー・サイドバー・下部導線を操作できなくする。 */
  pending?: boolean;
};
export function AppShell({
  service,
  navigation,
  children,
  services,
  mobileServices,
  tabs,
  extraNav,
  mobileTabs,
  workspace,
  footer,
  mobileEnd,
  headerEnd,
  brand,
  brandHref = "/app",
  onBrandClick,
  mobileBrand,
  productLabel,
  routeKey,
  title,
  breadcrumb,
  contentWidth = "wide",
  collapsible = true,
  defaultCollapsed = false,
  autoCollapseSidebar = false,
  navigationLabel = "メインメニュー",
  mainClassName,
  contextBar,
  onSearch,
  pending = false,
}: AppShellProps) {
  const isAutoCollapsed = Boolean(autoCollapseSidebar);
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => readCollapsed(defaultCollapsed));
  const [autoCollapseOverride, setAutoCollapseOverride] = useState<{
    active: boolean;
    collapsed: boolean | null;
  }>({ active: isAutoCollapsed, collapsed: null });
  if (autoCollapseOverride.active !== isAutoCollapsed) {
    setAutoCollapseOverride({ active: isAutoCollapsed, collapsed: null });
  }
  const [mobile, setMobile] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia(MOBILE_SHELL_QUERY).matches,
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const previousRoute = useRef(routeKey);
  const sidebarId = useId();
  const mainId = useId();
  const menuActive = mobile && open;
  const dismissSeenToasts = useSeenToastDismissal();
  const rootRef = useRef<HTMLDivElement>(null);

  const toggleCollapsed = useCallback(() => {
    if (isAutoCollapsed) {
      setAutoCollapseOverride((current) => {
        const currentValue = current.active && current.collapsed !== null ? current.collapsed : true;
        return { active: true, collapsed: !currentValue };
      });
      return;
    }
    setCollapsed((current) => {
      const next = !current;
      writeCollapsed(next);
      return next;
    });
  }, [isAutoCollapsed]);

  // `[` toggles sidebar collapse on desktop when not typing in a field or dialog.
  useEffect(() => {
    if (!collapsible || mobile) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "[" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (
        target.isContentEditable ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
        target.closest("dialog[open]")
      ) {
        return;
      }
      event.preventDefault();
      toggleCollapsed();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [collapsible, mobile, toggleCollapsed]);

  // サービスの行き先は権限が届くまで決まらないので、読み込み中は導線とサイドバー下部を操作できなくする。
  useLayoutEffect(() => {
    if (!pending) return;
    const nodes = [
      ...(rootRef.current?.querySelectorAll<HTMLElement>(".sidebar, .topbar__end, .mhead__end, .wtabs--mobile, .mnav") ?? []),
    ];
    for (const node of nodes) {
      node.inert = true;
      node.setAttribute("aria-disabled", "true");
    }
    return () => {
      for (const node of nodes) {
        node.inert = false;
        node.removeAttribute("aria-disabled");
      }
    };
  }, [pending, services, mobileServices, tabs, mobileTabs]);

  useEffect(() => {
    const media = window.matchMedia(MOBILE_SHELL_QUERY);
    const update = () => {
      setMobile(media.matches);
      if (!media.matches) setOpen(false);
    };
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);

  useLayoutEffect(() => {
    if (!menuActive) return;
    const unlockScroll = lockPageScroll();
    closeRef.current?.focus();
    return () => {
      unlockScroll();
      if (triggerRef.current?.getClientRects().length)
        triggerRef.current.focus();
    };
  }, [menuActive]);

  useEffect(() => {
    const customProduct = productLabel?.trim();
    document.title = customProduct
      ? (title ? `${title} | ${customProduct}` : customProduct)
      : pageTitle(service, title);
    if (previousRoute.current === routeKey) return;
    previousRoute.current = routeKey;
    setOpen(false);
    dismissSeenToasts?.();
    const frame = requestAnimationFrame(() =>
      mainRef.current?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [routeKey, service, title, productLabel, dismissSeenToasts]);

  const mark = brand ?? <Brand service={service} label={productLabel} href={brandHref} onClick={onBrandClick} />;
  const compactMark = mobileBrand ?? <Brand service={service} label={productLabel} compact href={brandHref} onClick={onBrandClick} />;
  const effectiveCollapsed = isAutoCollapsed
    ? (autoCollapseOverride.active && autoCollapseOverride.collapsed !== null
      ? autoCollapseOverride.collapsed
      : true)
    : collapsed;
  const desktopCollapsed = collapsible && !mobile && effectiveCollapsed;
  const bottomBar = mobileTabs ?? mobileServices;

  const sidebar = (
    <aside
      id={sidebarId}
      className="sidebar"
      aria-label={navigationLabel}
      role={menuActive ? "dialog" : undefined}
      aria-modal={menuActive || undefined}
      aria-hidden={(mobile && !open) || undefined}
      inert={(mobile && !open) || undefined}
      onClick={(event) => {
        if (mobile && (event.target as HTMLElement).closest("a[href]"))
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (!menuActive) return;
        if ((event.target as HTMLElement).closest("dialog[open]")) return;
        if (event.key === "Escape") {
          if (document.querySelector(":popover-open")) return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
        if (event.key !== "Tab") return;
        const nodes = [
          ...event.currentTarget.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ].filter(
          (node) =>
            node.tabIndex >= 0 &&
            !node.closest("[inert]") &&
            node.getClientRects().length > 0,
        );
        const first = nodes[0],
          last = nodes.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      {services}
      <div className="navpanel">
        <div className="navpanel__top">
          {mark}
          <button
            ref={closeRef}
            type="button"
            className="icon-btn drawer-close"
            onClick={() => setOpen(false)}
            aria-label="メニューを閉じる"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        {workspace}
        <div className="navpanel__body">
          {tabs}
          {navigation && (
            <nav className="nav" aria-label={navigationLabel}>
              {navigation}
            </nav>
          )}
          {extraNav}
          {mobile && onSearch && (
            <button
              type="button"
              className="nav__item m-only"
              onClick={() => {
                setOpen(false);
                onSearch();
              }}
            >
              <MagnifyingGlass size={20} aria-hidden="true" />
              <span className="nav__label">検索</span>
            </button>
          )}
        </div>
        {footer}
      </div>
    </aside>
  );

  return (
    <div
      ref={rootRef}
      className={`app${menuActive ? " is-drawer" : ""}${desktopCollapsed ? " is-collapsed" : ""}${pending ? " is-pending" : ""}`}
    >
      <a
        className="skip-link"
        href={`#${mainId}`}
        inert={menuActive || undefined}
      >
        本文へ移動
      </a>
      <SidebarCollapsedContext.Provider value={desktopCollapsed}>
        {sidebar}
      </SidebarCollapsedContext.Provider>
      {menuActive && (
        <button
          type="button"
          tabIndex={-1}
          className="drawer-scrim"
          onClick={() => setOpen(false)}
          aria-label="メニューを閉じる"
        />
      )}
      <div className="workspace" inert={menuActive || undefined}>
        <header className="mhead">
          <IconButton
            ref={triggerRef}
            label="メニューを開く"
            type="button"
            className="icon-btn"
            aria-label="メニューを開く"
            aria-expanded={menuActive}
            aria-controls={sidebarId}
            onClick={() => setOpen(true)}
          >
            <List size={20} aria-hidden="true" />
          </IconButton>
          {title ? (
            <>
              <span className="mhead__brand">{compactMark}</span>
              <span className="mhead__title">{title}</span>
            </>
          ) : (
            <span className="mhead__title">{mobileBrand ?? mark}</span>
          )}
          <div className="mhead__end">
            {mobileEnd}
          </div>
        </header>
        {contextBar ?? (
          <header className="topbar">
            <div className="topbar__start">
              {collapsible && (
                <IconButton
                  label={desktopCollapsed ? "サイドバーを展開" : "サイドバーを折りたたむ"}
                  title={desktopCollapsed ? "サイドバーを展開 ([)" : "サイドバーを折りたたむ ([)"}
                  type="button"
                  className="icon-btn topbar__toggle"
                  aria-expanded={!desktopCollapsed}
                  aria-controls={sidebarId}
                  onClick={toggleCollapsed}
                >
                  <SidebarSimple size={18} aria-hidden="true" />
                </IconButton>
              )}
              <nav className="topbar__crumb" aria-label="パンくず">
                {breadcrumb ?? (title ? <span className="topbar__title" aria-current="page">{title}</span> : null)}
              </nav>
            </div>
            <div className="topbar__end">
              {onSearch && <SearchButton variant="compact" onClick={onSearch} />}
              {headerEnd}
            </div>
          </header>
        )}
        <main
          ref={mainRef}
          id={mainId}
          tabIndex={-1}
          className={`main main--${contentWidth}${mainClassName ? ` ${mainClassName}` : ""}`}
        >
          <div className="main__inner">{children}</div>
        </main>
        {bottomBar}
      </div>
    </div>
  );
}
