import {
  Fragment,
  type AnchorHTMLAttributes,
  type ReactNode,
} from "react";
import { LockSimple } from "@phosphor-icons/react";
import {
  getService,
  serviceHref,
  type ServiceCatalogItem,
  type ServiceId,
  type WorkContext,
} from "@service-arito/brand";
import { ServiceGlyph } from "./primitives.js";

/** Services the person cannot open in the current workspace, each with the reason shown to them. */
export type UnavailableServices = Partial<Record<ServiceId, string>>;
/** Called when an unavailable service is chosen; the caller shows the reason (e.g. as a toast). */
export type UnavailableServiceHandler = (
  service: ServiceCatalogItem,
  reason: string,
) => void;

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
  { id: "overview", label: "概要", shortLabel: "ホーム" },
  { id: "li1", label: getService("li1").name },
  { id: "banner", label: getService("banner").name },
  { id: "logset", label: getService("logset").name, shortLabel: "更新" },
  { id: "clip", label: getService("clip").name, shortLabel: "エラー" },
];

function serviceOf(tab: WorkTabId): ServiceId {
  return tab === "overview" ? "account" : tab;
}

type TabVariant = "sidebar" | "mobile";

function tabLabel(tab: (typeof TABS)[number], variant: TabVariant) {
  const short = variant === "mobile" && tab.shortLabel;
  return (
    <>
      <ServiceGlyph icon={getService(serviceOf(tab.id)).icon} size={20} />
      <span className={variant === "mobile" ? "wtabs__mobile-label" : "wtabs__label"} aria-hidden={short ? true : undefined}>
        {short || tab.label}
      </span>
      {short && <span className="vh">{tab.label}</span>}
    </>
  );
}

export function WorkTabs({
  current,
  context,
  source,
  variant,
  unavailable,
  onUnavailableSelect,
  onPrefetch,
  renderLink,
  subNavigation,
  hasActiveChild = false,
}: {
  current: ServiceId;
  context: WorkContext;
  /** The service the links are leaving from, used for the `from` query. */
  source: ServiceId;
  variant: TabVariant;
  unavailable?: UnavailableServices;
  onUnavailableSelect?: UnavailableServiceHandler;
  onPrefetch?: (tab: WorkTabItem) => void;
  renderLink?: WorkTabLinkRenderer;
  /** Inline sub-navigation rendered directly under the active service in `sidebar`. */
  subNavigation?: ReactNode;
  /** True when a child item in the sidebar is the current page; keeps the parent as text-only bold. */
  hasActiveChild?: boolean;
}) {
  const selectedId = current === "account" ? "overview" : current;
  const showSub = (variant === "sidebar") && Boolean(subNavigation);
  return (
    <nav
      className={`wtabs wtabs--${variant}`}
      aria-label="サービス"
    >
      {TABS.map((definition) => {
        const tab = definition.id === "overview"
          ? { ...definition, label: context.workId ? "作品ホーム" : context.circleId ? "サークルホーム" : definition.label }
          : definition;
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
        if (reason)
          return (
            <div key={tab.id} className="wtabs__group">
              <button
                type="button"
                className="wtabs__item is-locked"
                aria-disabled="true"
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
        const isCurrentLeaf = selected && !hasActiveChild;
        const stateClass = isCurrentLeaf ? " is-current" : selected ? " is-parent" : "";
        const props: AnchorHTMLAttributes<HTMLAnchorElement> = {
          className: `wtabs__item${stateClass}`,
          href,
          title: variant === "sidebar" ? tab.label : undefined,
          "aria-current": isCurrentLeaf ? "page" : undefined,
          onPointerEnter: selected ? undefined : () => onPrefetch?.(item),
          onFocus: selected ? undefined : () => onPrefetch?.(item),
          children: tabLabel(tab, variant),
        };
        const link = renderLink ? renderLink(item, props, selected) : <a {...props} />;
        if (variant === "sidebar") {
          return (
            <div key={tab.id} className="wtabs__group">
              {link}
              {selected && showSub && (
                <div className="wtabs__sub">{subNavigation}</div>
              )}
            </div>
          );
        }
        return <Fragment key={tab.id}>{link}</Fragment>;
      })}
    </nav>
  );
}
