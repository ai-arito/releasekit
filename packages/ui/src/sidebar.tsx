import { Text } from '@astryxdesign/core/Text';
import { IconButton, Button } from './primitives.js';
import { SideNavItem } from '@astryxdesign/core/SideNav';
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type AnchorHTMLAttributes,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  BookOpen,
  CaretDown,
  CaretRight,
  ChatCircleText,
  ClockCounterClockwise,
  Compass,
  DotsThree,
  Lifebuoy,
  MagnifyingGlass,
  PlugsConnected,
  ShieldCheck,
  SignOut,
  UserCircle,
  X,
} from "@phosphor-icons/react";
import type { Theme } from "@service-arito/brand";
import { Avatar, Notice } from "./primitives.js";
import { Segments, Tag } from "./content.js";
import { Popover } from "./overlays.js";
export type SidebarNavItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  href: string;
  active?: boolean;
  badge?: number | string;
  /**
   * Child pages. Given and non-empty: shown under the item with a down caret.
   * Given and empty: the item is a collapsed parent with a right caret. Omitted: a plain item.
   */
  children?: readonly SidebarNavItem[];
  detail?: string;
};
export type SidebarNavigationProps = {
  items: readonly SidebarNavItem[];
  renderLink?: (
    item: SidebarNavItem,
    props: AnchorHTMLAttributes<HTMLAnchorElement>,
  ) => ReactNode;
};
/**
 * Only the page the person is on is filled and bold. A parent whose child is current shows that it is open
 * with the text colour and a down caret only.
 */
export function SidebarNavigation({
  items,
  renderLink,
}: SidebarNavigationProps) {
  function render(item: SidebarNavItem, props: AnchorHTMLAttributes<HTMLAnchorElement>) {
    return renderLink ? renderLink(item, props) : <a {...props} />;
  }
  return <>{items.map(item => {
    const Destination = (props: AnchorHTMLAttributes<HTMLAnchorElement>) => render(item, props);
    const childCurrent = item.children?.some(child => child.active);
    return <div key={item.id} className="nav__group">
      <SideNavItem as={Destination} href={item.href} label={item.label} icon={item.icon}
        actions={item.detail ? <Text type="supporting">{item.detail}</Text> : undefined}
        isSelected={Boolean(item.active) && !childCurrent} aria-current={item.active && !childCurrent ? 'page' : undefined}
        endContent={item.badge !== undefined ? <Tag>{item.badge}</Tag> : item.children ? item.children.length ? <CaretDown size={14} /> : <CaretRight size={14} /> : undefined} />
      {Boolean(item.children?.length) && <div className="nav__children" role="group" aria-label={item.label}>
        {item.children!.map(child => {
          const ChildDestination = (props: AnchorHTMLAttributes<HTMLAnchorElement>) => render(child, props);
          return <SideNavItem key={child.id} as={ChildDestination} href={child.href} label={child.label} isSelected={child.active} aria-current={child.active ? 'page' : undefined} />;
        })}
      </div>}
    </div>;
  })}</>;
}

export type SidebarDocItem = {
  id: string;
  label: string;
  href?: string;
  external?: boolean;
  onSelect?: () => void;
  /** 既定 "all"。 "developer" は developerMode === true のときのみ表示する。 */
  audience?: "all" | "developer";
};

export type AccountMenuUser = {
  name: string;
  email: string;
  avatarUrl?: string | null;
};
export type AccountMenuProps = {
  user: AccountMenuUser;
  theme: Theme;
  onThemeChange: (theme: Theme) => Promise<void>;
  settingsHref: string;
  securityHref?: string;
  integrationsHref?: string;
  onLogout: () => void;
  variant?: "sidebar" | "header";
  version?: string;
  onChangelog?: () => void;
  docs?: readonly SidebarDocItem[];
  /** 既定 "ガイド"（一般制作者向けに統一） */
  docsLabel?: string;
  /** 既定 false。true のとき audience: "developer" の docs 項目も表示する。 */
  developerMode?: boolean;
  /** オンボーディングツアーの再表示ハンドラ。指定時は「使い方ツアーを見る」項目を表示する。 */
  onReplayOnboarding?: () => void;
  supportHref?: string;
  onFeedback?: () => void;
  termsHref?: string;
  privacyHref?: string;
  legalExtra?: ReactNode;
};
const THEME_OPTIONS = [
  { id: "light", label: "ライト" },
  { id: "dark", label: "ダーク" },
  { id: "system", label: "自動" },
] as const;
/**
 * The name and e-mail appear on the trigger only (and in the sheet header on mobile). The menu holds
 * theme, account, changelog, docs, support, feedback, logout, and legal links.
 */
export function AccountMenu({
  user,
  theme,
  onThemeChange,
  settingsHref,
  securityHref,
  integrationsHref,
  onLogout,
  variant = "sidebar",
  version,
  onChangelog,
  docs,
  docsLabel = "ガイド",
  developerMode = false,
  onReplayOnboarding,
  supportHref,
  onFeedback,
  termsHref,
  privacyHref,
  legalExtra,
}: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) {
      setError(null);
      setDocsOpen(false);
    }
  }, [open]);
  async function change(value: Theme) {
    if (pending.current || value === theme) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await onThemeChange(value);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "テーマを保存できませんでした。",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function close(then?: () => void) {
    setOpen(false);
    then?.();
  }
  const visibleDocs = (docs ?? []).filter(
    (item) => item.audience !== "developer" || developerMode,
  );
  const hasDocs = visibleDocs.length > 0;
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={variant === "header" ? "icon-btn" : "me"}
        aria-label="アカウントメニュー"
        title={variant === "sidebar" ? `${user.name} (${user.email})` : "アカウントメニュー"}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar name={user.name} src={user.avatarUrl} />
        {variant === "sidebar" && (
          <>
            <span className="me__text">
              <span className="me__name">{user.name}</span>
              <span className="me__mail">{user.email}</span>
            </span>
            <DotsThree size={20} className="me__dots" aria-hidden="true" />
          </>
        )}
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        label="アカウントメニュー"
        anchor={anchor}
        placement={variant === "header" ? "below" : "account"}
        className="popover menu sheet"
      >
        <div className="sheet-head">
          <span className="who" style={{ flex: 1 }}>
            <Avatar name={user.name} src={user.avatarUrl} size="md" />
            <span className="who__text">
              <span className="who__name"><Text as="span" type="body">{user.name}</Text></span>
              <span className="who__sub"><Text as="span" type="supporting">{user.email}</Text></span>
            </span>
          </span>
          <IconButton label="閉じる" type="button" className="icon-btn" aria-label="閉じる" onClick={() => close()}>
            <X size={20} aria-hidden="true" />
          </IconButton>
        </div>
        <div className="menu__section">
          <p className="menu__label">テーマ</p>
          <Segments
            label="テーマ"
            options={THEME_OPTIONS}
            value={theme}
            onChange={(value) => void change(value as Theme)}
            block
            disabled={busy}
          />
          {error && (
            <Notice announce tone="danger">
              {error}
            </Notice>
          )}
        </div>
        <div className="menu__section">
          <Button variant="ghost" className="menu__item" start href={settingsHref} onClick={() => close()}>
            <UserCircle size={18} aria-hidden="true" />
            プロフィール
          </Button>
          {securityHref && (
            <Button variant="ghost" className="menu__item" start href={securityHref} onClick={() => close()}>
              <ShieldCheck size={18} aria-hidden="true" />
              ログインとセキュリティ
            </Button>
          )}
          {integrationsHref && (
            <Button variant="ghost" className="menu__item" start href={integrationsHref} onClick={() => close()}>
              <PlugsConnected size={18} aria-hidden="true" />
              許可したアプリ
            </Button>
          )}
          {onChangelog && (
            <Button variant="ghost" type="button" className="menu__item" start onClick={() => close(onChangelog)}>
              <ClockCounterClockwise size={18} aria-hidden="true" />
              更新履歴
              {version && <span className="menu__meta">v{version}</span>}
            </Button>
          )}
        </div>
        {(hasDocs || onReplayOnboarding || supportHref || onFeedback) && (
          <div className="menu__section">
            {onReplayOnboarding && (
              <Button variant="ghost" type="button" className="menu__item" start onClick={() => close(onReplayOnboarding)}>
                <Compass size={18} aria-hidden="true" />
                使い方ツアーを見る
              </Button>
            )}
            {hasDocs && (
              <>
                <Button
                  variant="ghost"
                  type="button"
                  className="menu__item"
                  start
                  aria-expanded={docsOpen}
                  onClick={() => setDocsOpen((o) => !o)}
                >
                  <BookOpen size={18} aria-hidden="true" />
                  <span>{docsLabel}</span>
                  {docsOpen ? (
                    <CaretDown size={14} className="menu__meta" aria-hidden="true" />
                  ) : (
                    <CaretRight size={14} className="menu__meta" aria-hidden="true" />
                  )}
                </Button>
                {docsOpen && (
                  <div className="menu__sub" role="group" aria-label={docsLabel}>
                    {visibleDocs.map((item) =>
                      item.href ? (
                        <Button
                          key={item.id}
                          variant="ghost"
                          className="menu__item"
                          start
                          href={item.href}
                          target={item.external ? "_blank" : undefined}
                          rel={item.external ? "noopener noreferrer" : undefined}
                          onClick={() => close(item.onSelect)}
                        >
                          <span>{item.label}</span>
                          {item.external && (
                            <ArrowUpRight size={14} className="menu__meta" aria-hidden="true" />
                          )}
                        </Button>
                      ) : (
                        <Button
                          key={item.id}
                          variant="ghost"
                          type="button"
                          className="menu__item"
                          start
                          onClick={() => close(item.onSelect)}
                        >
                          <span>{item.label}</span>
                        </Button>
                      ),
                    )}
                  </div>
                )}
              </>
            )}
            {supportHref && (
              <Button variant="ghost" className="menu__item" start href={supportHref} onClick={() => close()}>
                <Lifebuoy size={18} aria-hidden="true" />
                サポート
              </Button>
            )}
            {onFeedback && (
              <Button variant="ghost" type="button" className="menu__item" start onClick={() => close(onFeedback)}>
                <ChatCircleText size={18} aria-hidden="true" />
                不具合の報告・ご意見
              </Button>
            )}
          </div>
        )}
        <div className="menu__section">
          <Button variant="ghost" type="button" className="menu__item" start onClick={() => close(onLogout)}>
            <SignOut size={18} aria-hidden="true" />
            ログアウト
          </Button>
        </div>
        {termsHref && privacyHref && (
          <nav
            className="legal menu__legal"
            aria-label="利用規約とプライバシー"
            onClick={(event) => {
              if ((event.target as HTMLElement).closest("a")) close();
            }}
          >
            <a href={termsHref}>利用規約</a>
            <a href={privacyHref}>プライバシー</a>
            {legalExtra}
          </nav>
        )}
      </Popover>
    </>
  );
}
export type SidebarFooterProps = {
  accountMenu: ReactNode;
  /** Optional bottom-most switch action (e.g. `SidebarSwitchButton`) rendered below the account menu. */
  switchAction?: ReactNode;
};
export function SidebarFooter({ accountMenu, switchAction }: SidebarFooterProps) {
  return (
    <div className="sidefoot">
      {accountMenu}
      {switchAction}
    </div>
  );
}
export function ContextBar({
  children,
  onSearch,
  end,
}: {
  children?: ReactNode;
  onSearch: () => void;
  /** Desktop-only controls after the search button (for example the account menu when there is no sidebar). */
  end?: ReactNode;
}) {
  return (
    <header className="ctxbar">
      {children}
      <SearchButton onClick={onSearch} />
      {end && <div className="ctxbar__end d-only">{end}</div>}
    </header>
  );
}
function isApplePlatform(): boolean {
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ?? navigator.platform;
  return /mac|iphone|ipad|ipod/i.test(platform);
}
const subscribeNever = () => () => {};
/** The shortcut modifier for this OS: ⌘ on Apple platforms, Ctrl elsewhere. */
export function useShortcutModifier(): "⌘" | "Ctrl" {
  return useSyncExternalStore(
    subscribeNever,
    () => (isApplePlatform() ? "⌘" : "Ctrl"),
    () => "Ctrl",
  );
}
export function SearchButton({
  onClick,
  variant = "desktop",
}: {
  onClick: () => void;
  variant?: "desktop" | "mobile" | "intent" | "compact";
}) {
  const modifier = useShortcutModifier();
  if (variant === "mobile")
    return (
      <IconButton label="検索" type="button" className="icon-btn" onClick={onClick} aria-label="検索">
        <MagnifyingGlass size={20} aria-hidden="true" />
      </IconButton>
    );
  if (variant === "compact")
    return (
      <button type="button" className="search search--compact" onClick={onClick} aria-label="検索" aria-keyshortcuts={modifier === "⌘" ? "Meta+K" : "Control+K"}>
        <MagnifyingGlass size={18} aria-hidden="true" />
        <span className="kbds" aria-hidden="true">
          <kbd className="kbd">{modifier}</kbd>
          <kbd className="kbd">K</kbd>
        </span>
      </button>
    );
  if (variant === "intent")
    return (
      <button type="button" className="entry" onClick={onClick} aria-keyshortcuts="/">
        <MagnifyingGlass size={22} aria-hidden="true" />
        <span className="entry__label">やりたいことから探す</span>
        <kbd className="kbd" aria-hidden="true">/</kbd>
      </button>
    );
  return (
    <button type="button" className="search" onClick={onClick} aria-keyshortcuts={modifier === "⌘" ? "Meta+K" : "Control+K"}>
      <MagnifyingGlass size={18} aria-hidden="true" />
      <span className="search__label">検索</span>
      <span className="kbds" aria-hidden="true">
        <kbd className="kbd">{modifier}</kbd>
        <kbd className="kbd">K</kbd>
      </span>
    </button>
  );
}
