import {
  Fragment,
  type AnchorHTMLAttributes,
  type CSSProperties,
  type ReactNode,
} from "react";
import { LockSimple } from "@phosphor-icons/react";
import {
  LISTED_SERVICES,
  type ServiceCatalogItem,
  type ServiceId,
} from "@service-arito/brand";
import { ServiceGlyph } from "./primitives.js";
export type ServiceLinkRenderer = (
  service: ServiceCatalogItem,
  props: AnchorHTMLAttributes<HTMLAnchorElement>,
  current: boolean,
) => ReactNode;
/** Services the person cannot open in the current workspace, each with the reason shown to them. */
export type UnavailableServices = Partial<Record<ServiceId, string>>;
/** Called when an unavailable service is chosen; the caller shows the reason (e.g. as a toast). */
export type UnavailableServiceHandler = (
  service: ServiceCatalogItem,
  reason: string,
) => void;

/**
 * An unavailable service stays in place as a button instead of a link: the text colour drops and a lock is added
 * (no opacity, so the label keeps its contrast). Its name reads as unavailable and the reason is its description and tooltip.
 */
export function UnavailableService({
  service,
  reason,
  className,
  glyphSize,
  label,
  onSelect,
}: {
  service: ServiceCatalogItem;
  reason: string;
  className: string;
  glyphSize: number;
  label: ReactNode;
  onSelect?: UnavailableServiceHandler;
}) {
  return (
    <button
      type="button"
      className={`${className} is-locked`}
      aria-disabled="true"
      title={`${service.name}：${reason}`}
      aria-description={reason}
      onClick={() => onSelect?.(service, reason)}
    >
      <ServiceGlyph icon={service.icon} size={glyphSize} />
      {label}
      <LockSimple size={13} className="rail__lock" aria-hidden="true" />
    </button>
  );
}

/** `sidebar` is the icon rail beside the navigation panel; `mobile` is the bottom bar. Services only. */
export function ServiceNavigation({
  current,
  variant,
  services = LISTED_SERVICES,
  renderLink,
  unavailable,
  onUnavailableSelect,
}: {
  current?: ServiceId;
  variant: "sidebar" | "mobile";
  services?: readonly ServiceCatalogItem[];
  renderLink?: ServiceLinkRenderer;
  unavailable?: UnavailableServices;
  onUnavailableSelect?: UnavailableServiceHandler;
}) {
  const glyphSize = 22;
  const item = variant === "sidebar" ? "rail__item" : "mnav__item";
  return (
    <nav
      className={variant === "sidebar" ? "rail" : "mnav"}
      aria-label="サービス"
      style={{ "--service-count": services.length } as CSSProperties}
    >
      {services.map((service) => {
        const selected = service.id === current;
        const reason = selected ? undefined : unavailable?.[service.id];
        if (reason)
          return (
            <UnavailableService
              key={service.id}
              service={service}
              reason={reason}
              className={item}
              glyphSize={glyphSize}
              label={
                <span>
                  {service.name}
                  <span className="vh">（使えません）</span>
                </span>
              }
              onSelect={onUnavailableSelect}
            />
          );
        const props: AnchorHTMLAttributes<HTMLAnchorElement> = {
          className: `${item}${selected ? " is-current" : ""}`,
          href: service.href,
          "aria-current": selected ? "page" : undefined,
          children: (
            <>
              <ServiceGlyph icon={service.icon} size={glyphSize} />
              <span>{service.name}</span>
            </>
          ),
        };
        return (
          <Fragment key={service.id}>
            {renderLink ? (
              renderLink(service, props, selected)
            ) : (
              <a {...props} />
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}
