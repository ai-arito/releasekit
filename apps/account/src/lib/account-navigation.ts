import { contextSearch, getService, readWorkContext, safeReturnUrl, SERVICE_IDS, type ServiceId, type WorkContext } from "@service-arito/brand";

export type AccountLocation = { pathname: string; search: string };
export type AccountReturn = { href: string; service: ServiceId; name: string; productName: string };
export type AccountNavigation = { href: (path: string) => string; returnTo: AccountReturn | null; context: WorkContext | null };
const origin = new URL(getService("account").href).origin;

export function readAccountReturnTo(search: string): AccountReturn | null {
  const values = new URLSearchParams(search).getAll("returnTo");
  const value = values[0];
  if (values.length !== 1 || value === undefined) return null;
  let href: string;
  try { href = safeReturnUrl(value); } catch { return null; }
  const service = SERVICE_IDS.find((id) => id !== "account" && new URL(getService(id).href).origin === new URL(href).origin);
  if (!service) return null;
  const { name, productName } = getService(service);
  return { href, service, name, productName };
}

export function createAccountNavigation(location: AccountLocation, context: WorkContext | null): AccountNavigation {
  return {
    returnTo: context ? readAccountReturnTo(location.search) : null,
    context,
    href(path) {
      if (!/^\/app(?:\/[A-Za-z0-9_-]+)*\/?$/.test(path)) throw new Error("移動先を確認してください。");
      const target = new URL(safeReturnUrl(`${origin}${path}`));
      if (!context) return target.pathname;
      const route = readWorkContext("account", target);
      const next: WorkContext = route.circleId
        ? { circleId: route.circleId, workId: route.workId ?? (route.circleId === context.circleId ? context.workId : undefined) }
        : { circleId: context.circleId, workId: context.workId };
      target.search = contextSearch(next, context.source ?? "account");
      safeReturnUrl(target.href);
      return target.pathname + target.search;
    },
  };
}
