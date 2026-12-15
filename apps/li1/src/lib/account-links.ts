import { ACCOUNT_ORIGIN, contextSearch, safeReturnUrl } from "@service-arito/brand";

export function accountCircleHref(page: "overview" | "members" | "works", circleId: string, returnTo: string): string {
  const url = new URL(`/app/circles/${encodeURIComponent(circleId)}${page === "overview" ? "" : `/${page}`}`, ACCOUNT_ORIGIN);
  url.search = contextSearch({ circleId }, "li1");
  url.searchParams.set("returnTo", safeReturnUrl(returnTo));
  return url.href;
}
