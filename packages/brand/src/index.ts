/** Canonical product identities. `name` is the feature label, not the product name. */
export const BRAND_NAME = "ReleaseKit";
export const BRAND_NAME_JA = "リリースキット";
export const SERVICE_IDS = ["account", "li1", "banner", "logset", "clip", "comic"] as const;
export const SERVICE_ICON_NAMES = ["account", "link", "banner", "history", "clip", "comic"] as const;
export type ServiceId = (typeof SERVICE_IDS)[number];
export type ServiceIconName = (typeof SERVICE_ICON_NAMES)[number];
export const ACCOUNT_ORIGIN = "https://releasekit.app";
export const SERVICE_ICON_GLYPHS = {
  account: "account_circle", link: "link", banner: "photo_library", history: "history", clip: "assignment",
  comic: "menu_book",
} as const satisfies Record<ServiceIconName, string>;
export type ServiceSummary = { id: ServiceId; name: string; href: string; icon: ServiceIconName };
export type ServiceCatalogItem = ServiceSummary & {
  productName: typeof BRAND_NAME;
  pageTitle: string;
  faviconFile: `${ServiceId}.svg`;
  settingsHref: string;
  /** Only verified help destinations are listed; no guessed service routes. */
  helpHref: string | null;
  /** Whether the service appears in service navigation and in the SSO `services` list. */
  listed: boolean;
};
function service<T extends ServiceId>(id: T, name: string, icon: ServiceIconName, host: string, listed = true): ServiceCatalogItem {
  return {
    id, name, icon, href: id === "account" ? `${ACCOUNT_ORIGIN}/app` : `https://${host}.releasekit.example.com/app`, listed,
    productName: BRAND_NAME, pageTitle: id === "account" ? BRAND_NAME : `${name} | ${BRAND_NAME}`, faviconFile: `${id}.svg`,
    settingsHref: `${ACCOUNT_ORIGIN}/app/account`,
    helpHref: id === "account" ? `${ACCOUNT_ORIGIN}/docs/integrations/setup.md` : null,
  };
}
const catalog = {
  account: service("account", "アカウント", "account", "account"),
  li1: service("li1", "リンク", "link", "li1"),
  banner: service("banner", "バナー", "banner", "banner"),
  logset: service("logset", "更新履歴", "history", "logset"),
  clip: service("clip", "エラー監視", "clip", "clip"),
  comic: service("comic", "漫画", "comic", "comic", false),
} satisfies Record<ServiceId, ServiceCatalogItem>;
export const SERVICE_CATALOG: readonly ServiceCatalogItem[] = SERVICE_IDS.map((id) => catalog[id]);
/** Services shown to users. Navigation and the SSO `services` list are derived from this. */
export const LISTED_SERVICES: readonly ServiceCatalogItem[] = SERVICE_CATALOG.filter((item) => item.listed);
export function getService(id: ServiceId): ServiceCatalogItem { return catalog[id]; }
export function pageTitle(id: ServiceId, page?: string): string {
  return page ? `${page} | ${catalog[id].productName}` : catalog[id].pageTitle;
}
/** Explicit wire DTO: branding changes must not alter SSO/API response contracts. */
export const SERVICE_SUMMARIES: readonly ServiceSummary[] = LISTED_SERVICES.map(({ id, name, href, icon }) => ({ id, name, href, icon }));
export const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];
export { LAYOUT, MOBILE_SHELL_QUERY, THEME_COLORS } from './layout.js';
export { readWorkContext, contextSearch, serviceHref, safeReturnUrl, settingsHref, resolveContextWork, type WorkContext } from './context.js';
export { isTransientD1Error, retryTransientD1Read, transientD1Response, type RetryTransientD1Options } from "./d1.js";
