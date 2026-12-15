import type { AnchorHTMLAttributes, ReactNode } from "react";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import {
  ArrowsLeftRight,
  ChartLine,
  GitBranch,
  Images,
  NotePencil,
  SquaresFour,
  Timer,
  UserCircle,
  Wrench,
  type Icon,
} from "@phosphor-icons/react";
import { isSafeExtraNavHref, safeExtraNavHref } from "./extra-nav-href.js";
import { useSidebarCollapsed } from "./sidebar-context.js";

export { isSafeExtraNavHref, safeExtraNavHref };

export const EXTRA_NAV_ICONS = [
  "workspace",
  "issue",
  "timer",
  "library",
  "chart",
  "tool",
  "grid",
] as const;

export type ExtraNavIcon = (typeof EXTRA_NAV_ICONS)[number];

export type SidebarSwitchIcon = ExtraNavIcon | "account";

export type SidebarSwitchLink = {
  label: string;
  href: string;
  icon?: SidebarSwitchIcon;
};

export type SidebarSwitchButtonProps = {
  href: string;
  label: string;
  icon?: SidebarSwitchIcon;
  /** Overrides sidebar collapse context when rendered outside `AppShell`. */
  collapsed?: boolean;
  className?: string;
  renderLink?: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => ReactNode;
};

export type ExtraNavChildItem = {
  id: string;
  label: string;
  href: string;
  active?: boolean;
};

export type ExtraNavItem = {
  id: string;
  label: string;
  href: string;
  icon?: ExtraNavIcon;
  active?: boolean;
  children?: readonly Omit<ExtraNavItem, "children" | "icon">[];
};

export type ExtraNavSection = {
  id: string;
  label: string;
  items: readonly ExtraNavItem[];
};

export type ExtraNavLinkRenderer = (
  item: ExtraNavItem | ExtraNavChildItem,
  props: AnchorHTMLAttributes<HTMLAnchorElement>,
  current: boolean,
) => ReactNode;

export type ExtraNavigationProps = {
  sections: readonly ExtraNavSection[];
  renderLink?: ExtraNavLinkRenderer;
  /** Overrides sidebar collapse context when rendered outside `AppShell`. */
  collapsed?: boolean;
  className?: string;
};

const ICON_COMPONENTS: Record<ExtraNavIcon, Icon> = {
  workspace: NotePencil,
  issue: GitBranch,
  timer: Timer,
  library: Images,
  chart: ChartLine,
  tool: Wrench,
  grid: SquaresFour,
};

const SWITCH_ICON_COMPONENTS: Record<SidebarSwitchIcon, Icon> = {
  ...ICON_COMPONENTS,
  account: UserCircle,
};

type SanitizedExtraNavItem = Omit<ExtraNavItem, "children"> & {
  children: readonly ExtraNavChildItem[];
};

type SanitizedExtraNavSection = Omit<ExtraNavSection, "items"> & {
  items: readonly SanitizedExtraNavItem[];
};

function sanitizeSections(sections: readonly ExtraNavSection[]): SanitizedExtraNavSection[] {
  return sections.flatMap((section) => {
    const items = section.items.flatMap((item) => {
      const safeHref = safeExtraNavHref(item.href);
      if (!safeHref) return [];
      const children = (item.children ?? []).flatMap((child) => {
        const childHref = safeExtraNavHref(child.href);
        return childHref ? [{ ...child, href: childHref }] : [];
      });
      return [{ ...item, href: safeHref, children }];
    });
    return items.length > 0 ? [{ ...section, items }] : [];
  });
}

/**
 * Optional supplementary sidebar sections rendered with the same Astryx monochrome tokens as `WorkTabs`.
 * Omits items with unsafe URLs and collapses into an icon-only rail with tooltips when the desktop sidebar is collapsed.
 */
export function ExtraNavigation({
  sections,
  renderLink,
  collapsed,
  className,
}: ExtraNavigationProps) {
  const contextCollapsed = useSidebarCollapsed();
  const isCollapsed = collapsed ?? contextCollapsed;
  const visibleSections = sanitizeSections(sections);
  if (visibleSections.length === 0) return null;

  return (
    <div className={className ? `extra-nav ${className}` : "extra-nav"}>
      {visibleSections.map((section) => (
        <nav key={section.id} className="extra-nav__section" aria-label={section.label}>
          <p className="extra-nav__heading" aria-hidden="true">
            {section.label}
          </p>
          {section.items.map((item) => {
            const hasActiveChild = item.children.some((child) => Boolean(child.active));
            const isParentActive = Boolean(item.active) || hasActiveChild;
            const isCurrentLeaf = Boolean(item.active) && !hasActiveChild;
            const stateClass = isCurrentLeaf
              ? " is-current"
              : isParentActive
                ? " is-parent"
                : "";
            const iconKey: ExtraNavIcon =
              typeof item.icon === "string" && Object.hasOwn(ICON_COMPONENTS, item.icon)
                ? item.icon
                : "grid";
            const IconComponent = ICON_COMPONENTS[iconKey];
            const linkProps: AnchorHTMLAttributes<HTMLAnchorElement> = {
              className: `extra-nav__item${stateClass}`,
              href: item.href,
              title: isCollapsed ? undefined : item.label,
              "aria-label": isCollapsed ? item.label : undefined,
              "aria-current": isCurrentLeaf ? "page" : undefined,
              children: (
                <>
                  <IconComponent size={20} aria-hidden="true" />
                  <span className="extra-nav__label">{item.label}</span>
                </>
              ),
            };
            const link = renderLink
              ? renderLink(item, linkProps, isParentActive)
              : <a {...linkProps} />;

            return (
              <div key={item.id} className="extra-nav__group">
                {isCollapsed ? (
                  <Tooltip content={item.label} placement="end">
                    {link}
                  </Tooltip>
                ) : (
                  link
                )}
                {isParentActive && item.children.length > 0 && (
                  <div className="extra-nav__sub" role="group" aria-label={item.label}>
                    {item.children.map((child) => {
                      const childActive = Boolean(child.active);
                      const childProps: AnchorHTMLAttributes<HTMLAnchorElement> = {
                        className: `extra-nav__child${childActive ? " is-current" : ""}`,
                        href: child.href,
                        title: child.label,
                        "aria-current": childActive ? "page" : undefined,
                        children: <span className="extra-nav__label">{child.label}</span>,
                      };
                      return (
                        <span key={child.id} className="extra-nav__child-wrap">
                          {renderLink
                            ? renderLink(child, childProps, childActive)
                            : <a {...childProps} />}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      ))}
    </div>
  );
}

/**
 * Derives a single footer switch destination from dynamic `ExtraNavSection[]`, preferring `id === "workspace"`.
 */
export function resolveSidebarSwitchFromSections(
  sections: readonly ExtraNavSection[] | undefined,
): SidebarSwitchLink | null {
  if (!sections || sections.length === 0) return null;
  const visibleSections = sanitizeSections(sections);
  if (visibleSections.length === 0) return null;
  let target: SanitizedExtraNavItem | undefined;
  for (const section of visibleSections) {
    const found = section.items.find((item) => item.id.toLowerCase() === "workspace");
    if (found) {
      target = found;
      break;
    }
  }
  if (!target) {
    target = visibleSections[0]?.items[0];
  }
  if (!target) return null;
  const trimmedLabel = target.label.trim();
  if (!trimmedLabel) return null;
  const label = trimmedLabel.endsWith("へ切替") ? trimmedLabel : `${trimmedLabel} へ切替`;
  return {
    label,
    href: target.href,
    icon: target.icon ?? "workspace",
  };
}

/**
 * Bottom-most sidebar footer switch button rendered inside `SidebarFooter` (`switchAction` slot).
 * Validates `href` with `safeExtraNavHref` and collapses into a 40x40 icon button with Tooltip in mini sidebar mode.
 */
export function SidebarSwitchButton({
  href,
  label,
  icon = "workspace",
  collapsed,
  className,
  renderLink,
}: SidebarSwitchButtonProps) {
  const contextCollapsed = useSidebarCollapsed();
  const isCollapsed = collapsed ?? contextCollapsed;
  const safeHref = safeExtraNavHref(href);
  const trimmedLabel = typeof label === "string" ? label.trim() : "";
  if (!safeHref || !trimmedLabel) return null;

  const iconKey: SidebarSwitchIcon =
    typeof icon === "string" && Object.hasOwn(SWITCH_ICON_COMPONENTS, icon)
      ? icon
      : "workspace";
  const IconComponent = SWITCH_ICON_COMPONENTS[iconKey];

  const linkProps: AnchorHTMLAttributes<HTMLAnchorElement> = {
    className: className ? `sidefoot__switch ${className}` : "sidefoot__switch",
    href: safeHref,
    title: isCollapsed ? undefined : trimmedLabel,
    "aria-label": isCollapsed ? trimmedLabel : undefined,
    children: (
      <>
        <IconComponent size={18} aria-hidden="true" />
        <span className="sidefoot__switch-label">{trimmedLabel}</span>
        <ArrowsLeftRight size={14} className="sidefoot__switch-arrow" aria-hidden="true" />
      </>
    ),
  };

  const link = renderLink ? renderLink(linkProps) : <a {...linkProps} />;
  return isCollapsed ? (
    <Tooltip content={trimmedLabel} placement="end">
      {link}
    </Tooltip>
  ) : (
    link
  );
}
