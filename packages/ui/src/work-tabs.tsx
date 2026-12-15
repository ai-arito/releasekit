import {
  Fragment,
  type AnchorHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { LockSimple } from "@phosphor-icons/react";
import {
  getService,
  serviceHref,
  type ServiceId,
  type WorkContext,
} from "@service-arito/brand";
import { ServiceGlyph } from "./primitives.js";
import type {
  UnavailableServiceHandler,
  UnavailableServices,
} from "./service-navigation.js";

/** `overview` is the work page in account; the rest are the services that work with the same work. */
export type WorkTabId = "overview" | Exclude<ServiceId, "account" | "comic">;
export type WorkTabItem = {
  id: WorkTabId;
  label: string;
  /** Shorter label for the mobile bar. The full label stays as the accessible name. */
  shortLabel?: string;
  href: string;
};
export type WorkTabLinkRenderer = (
  tab: WorkTabItem,
  props: AnchorHTMLAttributes<HTMLAnchorElement>,
  current: boolean,
) => ReactNode;

const TABS: readonly { id: WorkTabId; label: string; shortLabel?: string }[] = [
  { id: "overview", label: "概要" },
  { id: "li1", label: getService("li1").name },
  { id: "banner", label: getService("banner").name },
  { id: "logset", label: getService("logset").name, shortLabel: "更新" },
  { id: "clip", label: getService("clip").name, shortLabel: "エラー" },
];

function serviceOf(tab: WorkTabId): ServiceId {
  return tab === "overview" ? "account" : tab;
}

/** The label the item shows: icon+text in sidebar/menu/mobile, mark in header, text in bar. */
function tabLabel(
  tab: (typeof TABS)[number],
  variant: "bar" | "mobile" | "header" | "menu" | "sidebar",
) {
  if (variant === "header")
    return (
      <>
        <ServiceGlyph icon={getService(serviceOf(tab.id)).icon} size={20} />
        <span className="vh">{tab.label}</span>
      </>
    );
  if (variant === "sidebar" || variant === "menu")
    return (
      <>
        <ServiceGlyph icon={getService(serviceOf(tab.id)).icon} size={20} />
        <span className="wtabs__label">{tab.label}</span>
      </>
    );
  if (variant === "mobile")
    return (
      <>
        <ServiceGlyph icon={getService(serviceOf(tab.id)).icon} size={20} />
        {tab.shortLabel ? (
          <>
            <span className="wtabs__mobile-label" aria-hidden="true">{tab.shortLabel}</span>
            <span className="vh">{tab.label}</span>
          </>
        ) : (
          <span className="wtabs__mobile-label">{tab.label}</span>
        )}
      </>
    );
  return <span>{tab.label}</span>;
}

/**
 * The work workspace switcher: 概要 / リンク / バナー / 更新履歴 / エラー監視, each carrying the same circle and work.
 * `sidebar` is the unified vertical service list (with optional inline `subNavigation` under the active service),
 * `mobile` is the bottom bar with icon + label, `header` / `bar` / `menu` remain supported for compact contexts.
 * Services in `unavailable` stay in place as locked buttons.
 * `inboxCount` is the only count: it belongs to エラー監視 and is never repeated on another tab.
 */
export function WorkTabs({
  current,
  context,
  source,
  variant,
  unavailable,
  onUnavailableSelect,
  renderLink,
  inboxCount,
  subNavigation,
  hasActiveChild = false,
}: {
  current: ServiceId;
  context: WorkContext;
  /** The service the links are leaving from, used for the `from` query. */
  source: ServiceId;
  variant: "bar" | "mobile" | "header" | "menu" | "sidebar";
  unavailable?: UnavailableServices;
  onUnavailableSelect?: UnavailableServiceHandler;
  renderLink?: WorkTabLinkRenderer;
  inboxCount?: number | null;
  /** Inline sub-navigation rendered directly under the active service in `sidebar` / `menu` variants. */
  subNavigation?: ReactNode;
  /** True when a child item in `subNavigation` is the current page; keeps the parent as text-only bold. */
  hasActiveChild?: boolean;
}) {
  const selectedId = current === "account" ? "overview" : current;
  const rovingIndex = Math.max(
    0,
    TABS.findIndex((tab) => tab.id === selectedId),
  );
  const itemTabIndex = (index: number) =>
    variant === "header" ? (index === rovingIndex ? 0 : -1) : undefined;
  function moveHeaderFocus(event: KeyboardEvent<HTMLElement>) {
    if (variant !== "header") return;
    const { key } = event;
    if (key !== "ArrowRight" && key !== "ArrowLeft" && key !== "Home" && key !== "End")
      return;
    const focused = (event.target as HTMLElement).closest<HTMLElement>(".wtabs__item");
    if (!focused) return;
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(".wtabs__item"),
    ].filter((item) => item.getClientRects().length > 0);
    const index = items.indexOf(focused);
    if (index === -1) return;
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? items.length - 1
          : (index + (key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
    event.preventDefault();
    items[next]?.focus();
  }
  const showSub = (variant === "sidebar" || variant === "menu") && Boolean(subNavigation);
  return (
    <nav
      className={`wtabs wtabs--${variant}`}
      aria-label="サービス"
      {...(variant === "header" ? { onKeyDown: moveHeaderFocus } : {})}
    >
      {TABS.map((tab, index) => {
        const serviceId = serviceOf(tab.id);
        const selected = tab.id === selectedId;
        const reason = selected ? undefined : unavailable?.[serviceId];
        const href = serviceHref(serviceId, context, source);
        const item: WorkTabItem = {
          id: tab.id,
          label: tab.label,
          ...(tab.shortLabel ? { shortLabel: tab.shortLabel } : {}),
          href,
        };
        const count =
          tab.id === "clip" && inboxCount !== undefined && inboxCount !== null && inboxCount > 0
            ? inboxCount
            : null;
        if (reason)
          return (
            <div key={tab.id} className="wtabs__group">
              <button
                type="button"
                className="wtabs__item is-locked"
                aria-disabled="true"
                tabIndex={itemTabIndex(index)}
                aria-description={reason}
                title={`${tab.label}：${reason}`}
                onClick={() => onUnavailableSelect?.(getService(serviceId), reason)}
              >
                {tabLabel(tab, variant)}
                <span className="vh">（使えません）</span>
                <LockSimple size={13} className="wtabs__lock" aria-hidden="true" />
              </button>
            </div>
          );
        const isCurrentLeaf = selected && !(showSub && hasActiveChild);
        const stateClass = isCurrentLeaf ? " is-current" : selected ? " is-parent" : "";
        const props: AnchorHTMLAttributes<HTMLAnchorElement> = {
          className: `wtabs__item${stateClass}`,
          href,
          title: variant === "sidebar" ? tab.label : undefined,
          tabIndex: itemTabIndex(index),
          "aria-current": isCurrentLeaf ? "page" : undefined,
          children: (
            <>
              {tabLabel(tab, variant)}
              {count !== null && (
                <span className="wtabs__count">
                  <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
                  <span className="vh">未処理 {count}件</span>
                </span>
              )}
            </>
          ),
        };
        const link = renderLink ? renderLink(item, props, selected) : <a {...props} />;
        if (variant === "sidebar" || variant === "menu") {
          return (
            <div key={tab.id} className="wtabs__group">
              {link}
              {selected && showSub && (
                <div className="wtabs__sub">{subNavigation}</div>
              )}
            </div>
          );
        }
        return (
          <Fragment key={tab.id}>
            {variant === "header"
              ? <Tooltip content={tab.label} placement="below">{link}</Tooltip>
              : link}
          </Fragment>
        );
      })}
    </nav>
  );
}
