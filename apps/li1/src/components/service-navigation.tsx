import type { ReactNode } from "react";
import { LISTED_SERVICES, settingsHref, type WorkContext } from "@service-arito/brand";
import { WorkTabs as SharedWorkTabs, useToast } from "@service-arito/ui";
import { Link } from "react-router-dom";
import { managementPath } from "../../shared/management-context";
import type { Session } from "../lib/types";

function unavailableServices(services: Readonly<Session["services"]>) {
  return Object.fromEntries(LISTED_SERVICES.filter(service => !services.some(allowed => allowed.id === service.id)).map(service => [service.id, "このサービスを利用する権限がありません"]));
}

export function WorkTabs({ services, context, variant, inboxCount, subNavigation, hasActiveChild }: {
  services: Readonly<Session["services"]>;
  context: WorkContext;
  variant: "bar" | "mobile" | "header" | "menu" | "sidebar";
  inboxCount?: number | null;
  subNavigation?: ReactNode;
  hasActiveChild?: boolean;
}) {
  const { showToast } = useToast();
  const returnTo = `https://li1.releasekit.example.com${managementPath(context)}`;
  return <SharedWorkTabs current="li1" source="li1" context={context} variant={variant} inboxCount={inboxCount}
    subNavigation={subNavigation} hasActiveChild={hasActiveChild}
    unavailable={unavailableServices(services)} onUnavailableSelect={(_service, reason) => showToast(reason, "info")}
    renderLink={(tab, props) => tab.id === "overview"
      ? <a {...props} href={settingsHref("/app", context, "li1", returnTo)} />
      : tab.id === "li1" ? <Link {...props} to={managementPath(context)} /> : <a {...props} />} />;
}
