import { Fragment, type AnchorHTMLAttributes } from "react";
import {
  LISTED_SERVICES,
  type ServiceCatalogItem,
  type ServiceId,
} from "@service-arito/brand";
import { ServiceGlyph } from "./primitives.js";
import {
  UnavailableService,
  type ServiceLinkRenderer,
  type UnavailableServiceHandler,
  type UnavailableServices,
} from "./service-navigation.js";

/**
 * Desktop service switcher shown as an icon column at the start of the sidebar. It holds services only;
 * support lives at the bottom of the navigation panel (SidebarFooter).
 * Pass it to `AppShell` as `services`; the shell lays the sidebar out in two columns when it is present.
 * Destinations and router links are the caller's responsibility through `renderLink`.
 * Services in `unavailable` are locked buttons; choosing one calls `onUnavailableSelect` with the reason.
 */
export function ServiceRail({
  current,
  services = LISTED_SERVICES,
  renderLink,
  label = "サービス",
  unavailable,
  onUnavailableSelect,
}: {
  current?: ServiceId;
  services?: readonly ServiceCatalogItem[];
  renderLink?: ServiceLinkRenderer;
  label?: string;
  unavailable?: UnavailableServices;
  onUnavailableSelect?: UnavailableServiceHandler;
}) {
  return (
    <nav className="rail" aria-label={label}>
      {services.map((service) => {
        const selected = service.id === current;
        const reason = selected ? undefined : unavailable?.[service.id];
        if (reason)
          return (
            <UnavailableService
              key={service.id}
              service={service}
              reason={reason}
              className="rail__item"
              glyphSize={22}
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
          className: `rail__item${selected ? " is-current" : ""}`,
          href: service.href,
          "aria-current": selected ? "page" : undefined,
          children: (
            <>
              <ServiceGlyph icon={service.icon} />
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
