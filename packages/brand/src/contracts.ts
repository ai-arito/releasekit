import { ACCOUNT_ORIGIN, getService, SERVICE_IDS, type Theme, type ServiceId } from "./index.js";

/** v1 is a wire contract, independent of the package major version. See cross-service.md. */
export const CROSS_SERVICE_CONTRACT_VERSION = 1 as const;
export const HUB_SERVICES = ["li1", "banner", "logset", "clip"] as const;
export type HubServiceId = (typeof HUB_SERVICES)[number];
export type UnifiedServiceId = Exclude<ServiceId, "comic">;
export const CROSS_SERVICE_PATHS = {
  browser: {
    context: "/api/v1/account/work-context",
    summary: "/api/v1/account/work-summary",
    search: "/api/v1/navigation/search",
    theme: "/api/v1/account/me",
    logout: "/api/v1/auth/logout",
    ai: "/api/v1/navigation/intent",
    support: "/app/support",
  },
  serviceBrowser: {
    context: "/api/v1/shared/work-context",
    summary: "/api/v1/shared/work-summary",
    search: "/api/v1/shared/search",
    theme: "/api/v1/shared/theme",
    ai: "/api/v1/shared/intent",
  },
  accountInternal: {
    contextRead: "/work-context/read",
    contextWrite: "/work-context/write",
    summary: "/work-summary",
    search: "/navigation/search",
    theme: "/preferences/theme",
    logout: "/sessions/revoke",
    aiStatus: "/navigation/intent/status",
    ai: "/navigation/intent",
    aiSelect: "/navigation/intent/select",
    bannerLink: "/banner/public-json-links",
    bannerLi1Links: "/banner/li1-links",
    logsetLink: "/li1/links/issue",
  },
  serviceInternal: {
    summary: "/work-summary",
    search: "/navigation/search",
    issueLink: "/links/issue",
    listLinks: "/links/list",
    backfillSources: "/links/sources/backfill",
  },
} as const;
export const CROSS_SERVICE_LIMITS = {
  summaryTargets: 100,
  searchQuery: 200,
  searchResults: 50,
  internalReadBytes: 64 * 1024,
  responseBytes: 1024 * 1024,
  timeoutMs: 5000,
} as const;

/** Entity-search navigation, separate from authentication return URLs. */
export const SEARCH_TARGET_ROUTES = {
  account: [
    "/app", "/app/support", "/app/account/profile", "/app/account/security", "/app/account/integrations",
    "/app/circles", "/app/circles/{circleId}", "/app/circles/{circleId}/members",
    "/app/circles/{circleId}/permissions", "/app/circles/{circleId}/works", "/app/circles/{circleId}/integrations",
    "/app/circles/{circleId}/settings", "/app/circles/{circleId}/works/{workId}",
  ],
  li1: ["/app"],
  banner: ["/app"],
  logset: ["/app"],
  // /app is only the circle-scoped clip:screen:overview, never a Clip entity.
  clip: ["/app", "/app/projects/{workId}", "/app/projects/{workId}/issues/{issueId}", "/app/projects/{workId}/clips/{clipId}"],
} as const;
/** Account screens may have no context; account candidates must include their result id. */
export type SearchTarget = { circleId?: string; workId?: string; id?: string };
const accountSearchScreens = {
  overview: "/app", support: "/app/support",
  "account.profile": "/app/account/profile", "account.security": "/app/account/security", "account.integrations": "/app/account/integrations",
  "circles.list": "/app/circles", "circle.members": "/app/circles/{circleId}/members", "circle.invitations": "/app/circles/{circleId}/members",
  "circle.permissions": "/app/circles/{circleId}/permissions", "circle.works": "/app/circles/{circleId}/works",
  "circle.integrations": "/app/circles/{circleId}/integrations", "circle.settings": "/app/circles/{circleId}/settings",
  "work.settings": "/app/circles/{circleId}/works/{workId}",
} satisfies Record<SettingsScreenId | "overview" | "support", string>;
const searchUuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const searchUuidPattern = new RegExp(`^${searchUuid}$`, "i");

function validateAccountSearchTarget(url: URL, target: SearchTarget): void {
  if (typeof target.id !== "string" || (target.circleId !== undefined && !searchUuidPattern.test(target.circleId)) ||
      (target.workId !== undefined && (!target.circleId || !searchUuidPattern.test(target.workId)))) throw new Error("検索先を確認してください。");
  if (target.id === "account:action:create-circle" && !target.circleId && !target.workId && !url.search && url.pathname === "/app/circles") return;
  if (target.id === "account:action:create-work" && target.circleId && !target.workId && !url.search && url.pathname === `/app/circles/${target.circleId}`) return;
  const screenPath = Object.entries(accountSearchScreens).find(([id]) => target.id === `account:screen:${id}`)?.[1];
  const circle = url.searchParams.get("circle") ?? undefined, work = url.searchParams.get("work") ?? undefined;
  if (screenPath || target.id === "account:action:invite") {
    const route = screenPath ?? "/app/circles/{circleId}/members";
    if ((route.includes("{circleId}") && !target.circleId) || (route.includes("{workId}") && !target.workId) ||
        url.pathname !== route.replace("{circleId}", target.circleId ?? "").replace("{workId}", target.workId ?? "") ||
        circle !== target.circleId || work !== target.workId) throw new Error("検索先の画面と作業対象が一致しません。");
    return;
  }
  // Entity URLs carry their target in the path. Query fields, when present, must agree too.
  if (!target.circleId || (circle !== undefined && circle !== target.circleId) || (work !== undefined && work !== target.workId)) throw new Error("検索先の作業対象が一致しません。");
  const path = `/app/circles/${target.circleId}`;
  if (target.id === `account:circle:${target.circleId}` && !target.workId && url.pathname === path) return;
  if (target.workId && target.id === `account:work:${target.workId}` && url.pathname === `${path}/works/${target.workId}`) return;
  if (target.id.startsWith("account:member:") && searchUuidPattern.test(target.id.slice("account:member:".length)) && !target.workId && url.pathname === `${path}/members`) return;
  throw new Error("検索先の対象IDが一致しません。");
}

export function safeSearchResultUrl(service: UnifiedServiceId, value: string, target: SearchTarget): string {
  if (!Object.hasOwn(SEARCH_TARGET_ROUTES, service) || value.length > 2048 || /[\\\x00-\x20\x7f]/u.test(value) || !value.startsWith("https://")) throw new Error("検索先を確認してください。");
  const url = new URL(value);
  if (url.origin !== new URL(getService(service).href).origin || url.username || url.password || url.hash) throw new Error("検索先を確認してください。");
  const allowedQuery = service === "li1" ? ["circle", "work", "from", "q", "sort", "nowork", "source"] : ["circle", "work", "from"];
  for (const key of url.searchParams.keys()) if (!allowedQuery.includes(key) || url.searchParams.getAll(key).length !== 1) throw new Error("検索先を確認してください。");
  const source = url.searchParams.get("from");
  if (source !== null && !SERVICE_IDS.includes(source as ServiceId)) throw new Error("検索先を確認してください。");
  if (service === "account") validateAccountSearchTarget(url, target);
  else {
    if (!target.circleId || url.searchParams.get("circle") !== target.circleId || (url.searchParams.get("work") ?? undefined) !== target.workId) throw new Error("検索先の作業対象が一致しません。");
    if (service === "clip") {
      const circleOverview = url.pathname === "/app" && target.id === "clip:screen:overview" && target.workId === undefined;
      if (!circleOverview) {
        if (!target.workId || !new RegExp(`^/app/projects/${searchUuid}(?:/(?:issues|clips)/${searchUuid})?$`, "i").test(url.pathname) || url.pathname.split("/")[3] !== target.workId) throw new Error("検索先を確認してください。");
        const segment = url.pathname.split("/")[4];
        const entityId = url.pathname.split("/")[5];
        if (segment === "issues" && entityId && target.id !== `clip:issue:${entityId}`) throw new Error("検索先のClipが一致しません。");
        if (segment === "clips" && entityId && target.id !== `clip:clip:${entityId}`) throw new Error("検索先のClipが一致しません。");
      }
    } else if (url.pathname !== "/app") throw new Error("検索先を確認してください。");
  }
  if (service === "li1") {
    if ((url.searchParams.get("q")?.length ?? 0) > CROSS_SERVICE_LIMITS.searchQuery) throw new Error("検索文字数を確認してください。");
    const sort = url.searchParams.get("sort"), nowork = url.searchParams.get("nowork"), issuance = url.searchParams.get("source");
    if (sort !== null && !["created", "updated", "memo", "work"].includes(sort)) throw new Error("検索先を確認してください。");
    if (nowork !== null && (nowork !== "1" || target.workId !== undefined)) throw new Error("検索先を確認してください。");
    if (issuance !== null && !["all", "manual", "banner", "logset"].includes(issuance)) throw new Error("検索先を確認してください。");
  }
  return url.href;
}

export type ContractErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONTEXT_CONFLICT"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE"
  | "INVALID_SERVICE_RESPONSE"
  | "SOURCE_CONFLICT"
  | "INTERNAL_ERROR";
export type ApiErrorBody = {
  error: { code: ContractErrorCode; message: string; details?: unknown };
};
export type ApiData<T> = { data: T };
/** Never accepted from an ordinary browser request body. Verified against the shared account session. */
export type AccountSessionIdentity = {
  userId: string;
  accountSessionId: string;
};
export type WorkTarget = { circleId: string; workId: string };
/** Null means explicit circle scope; it never implicitly selects the first work. */
export type SavedWorkContext = {
  circleId: string;
  workId: string | null;
} | null;
export type WorkContextSnapshot = {
  context: SavedWorkContext;
  revision: number;
  updatedAt: number | null;
};
export type SaveWorkContextRequest = {
  context: SavedWorkContext;
  expectedRevision: number;
};
export type InternalSaveWorkContextRequest = AccountSessionIdentity &
  SaveWorkContextRequest;

export type SummaryUnavailable =
  | { status: "forbidden" }
  | { status: "not-used" }
  | {
      status: "failed";
      code: "SERVICE_UNAVAILABLE" | "INVALID_SERVICE_RESPONSE";
      retryable: boolean;
    };
export type SummaryState<T> =
  { status: "ready"; value: T } | SummaryUnavailable;
/** A lower bound is displayed as e.g. 100+, never converted to an exact count. */
export type SummaryCount = { value: number; precision: "exact" | "at-least" };
export type LinkSummary = { links: SummaryCount };
export type BannerSummary = { live: SummaryCount; scheduled: SummaryCount };
export type LogsetRelease = {
  version: string;
  publishedAt: number;
  title?: string | null;
  updateType?: string | null;
  channel?: string | null;
};
export type LogsetRecentEntry = LogsetRelease & {
  state: "published" | "scheduled";
};
export type LogsetSummary = {
  latest: LogsetRelease | null;
  next: LogsetRelease | null;
  publishedCount?: SummaryCount;
  scheduledCount?: SummaryCount;
  recent?: readonly LogsetRecentEntry[];
};
export type ClipSummary = { attention: SummaryCount; unresolved: SummaryCount };
export type SummaryValueMap = {
  li1: LinkSummary;
  banner: BannerSummary;
  logset: LogsetSummary;
  clip: ClipSummary;
};
export type WorkServiceSummary = {
  [S in HubServiceId]: SummaryState<SummaryValueMap[S]>;
};
export type WorkSummary = WorkTarget & { services: WorkServiceSummary };
export type WorkSummaryRequest = { targets: readonly WorkTarget[] };
export type WorkSummaryResponse = {
  asOf: number;
  works: readonly WorkSummary[];
};
export type InternalWorkSummaryRequest = AccountSessionIdentity &
  WorkSummaryRequest;

export type ReadPermissionMap = {
  li1: "link.view";
  banner: "banner.view";
  logset: "logset.view";
  clip: "clip.view" | "clip.raw.view";
};
/** Dedicated read endpoints accept a minimal, account-produced authorization; no integration/tool usage counters. */
export type ServiceReadAuthorization<S extends HubServiceId> = {
  account: { id: string };
  circles: readonly {
    id: string;
    permissions: readonly ReadPermissionMap[S][];
    works: readonly { id: string }[];
  }[];
};
export type ServiceSummaryRequest<S extends HubServiceId> = {
  authorization: ServiceReadAuthorization<S>;
  targets: readonly WorkTarget[];
  asOf: number;
};
export type ServiceSummaryResponse<S extends HubServiceId> = {
  works: readonly (WorkTarget & {
    summary: SummaryState<SummaryValueMap[S]>;
  })[];
};

export type SearchGroup =
  | "screens"
  | "actions"
  | "circles"
  | "works"
  | "links"
  | "banners"
  | "entries"
  | "clips"
  | "members";
export type SearchResult = {
  id: string;
  group: SearchGroup;
  service: UnifiedServiceId;
  title: string;
  subtitle?: string;
  href: string;
  circleId?: string;
  workId?: string;
};
export type PaletteSearchRequest = {
  query: string;
  context: SavedWorkContext;
  limit: number;
};
export type PaletteSearchResponse = {
  results: readonly SearchResult[];
  services: Partial<
    Record<HubServiceId, "ready" | "forbidden" | "not-used" | "failed">
  >;
  hasMore: boolean;
};
export type InternalPaletteSearchRequest = AccountSessionIdentity &
  PaletteSearchRequest;
export type ServiceSearchRequest<S extends HubServiceId> =
  PaletteSearchRequest & { authorization: ServiceReadAuthorization<S> };
export type ServiceSearchResponse = {
  results: readonly SearchResult[];
  hasMore: boolean;
};
export type ThemeSaveRequest = { theme: Theme };
export type InternalThemeSaveRequest = AccountSessionIdentity &
  ThemeSaveRequest;
export type ThemeSaveResponse = { updated: true; theme: Theme };
/** アカウント共通の個人表示設定。他4サービスは内部 SSO / authorization レスポンスで参照する。 */
export type AccountPreferences = {
  theme: Theme;
  /** 既定 false。API 連携・Remote MCP・開発者向けコード例／ドキュメントの表示切替のみを行い、既存設定・キーは削除しない。 */
  developerMode: boolean;
};
/** 内部 SSO（/sso/consume・/authorization）および各サービスの Session.account が共有するアカウント型。 */
export type SharedAccountProfile = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  theme: Theme;
  developerMode: boolean;
};
export type DeveloperModeSaveRequest = { developerMode: boolean };
export type InternalDeveloperModeSaveRequest = AccountSessionIdentity &
  DeveloperModeSaveRequest;
export type DeveloperModeSaveResponse = {
  updated: true;
  developerMode: boolean;
};
export type LogoutScope = "local" | "all";
export type LogoutRequest = { scope: LogoutScope };
export type LogoutResponse = { loggedOut: true; scope: LogoutScope };
export type InternalLogoutResponse = { revoked: true };

export const LINK_SOURCES = ["manual", "banner", "logset"] as const;
export type LinkSource = (typeof LINK_SOURCES)[number];
export type BannerLinkIssueRequest = AccountSessionIdentity &
  WorkTarget & { locale: string };
export type LogsetLinkIssueRequest = AccountSessionIdentity &
  WorkTarget & {
    /** Public ID in the JSON URL /o/{publicId}.json, not the internal output UUID. */
    outputId: string;
    destinationUrl: string;
  };
/** source is set by account's binding-specific issuance handler, never by a browser or generic tool caller. */
export type ServiceLinkIssueRequest = {
  source: "banner" | "logset";
  userId: string;
  circleId: string;
  workId: string;
  destinationUrl: string;
  issuanceId: string;
};
export type IssuedServiceLink = {
  id: string;
  code: string;
  fixedUrl: string;
  destinationUrl: string;
  workId: string;
  source: "banner" | "logset";
};
/** banner → account (BannerInternalApi POST /banner/li1-links) → li1 (POST /links/list) link picker contract. */
export type BannerLi1LinksRequest = AccountSessionIdentity & {
  circleId: string;
  workId?: string | null;
  query?: string;
  limit?: number;
};
export type ServiceLinkListRequest = {
  circleId: string;
  workId?: string | null;
  query?: string;
  limit?: number;
};
export type ServiceLinkListItem = {
  id: string;
  code: string;
  shortUrl: string;
  destinationUrl: string;
  memo: string;
  workId: string | null;
  status: "active" | "disabled";
};
export type ServiceLinkListResponse = {
  links: readonly ServiceLinkListItem[];
};
export type BannerLi1LinksResponse = ServiceLinkListResponse;
/** Operator-only, dry-run first. Evidence refers to stored issued codes, never destination URL heuristics. */
export type LinkSourceBackfillRecord = {
  code: string;
  circleId: string;
  workId: string | null;
  source: "banner" | "logset";
  evidenceId: string;
};
export type LinkSourceBackfillRequest = {
  migrationId: string;
  dryRun: boolean;
  records: readonly LinkSourceBackfillRecord[];
};
export type LinkSourceBackfillResponse = {
  matched: number;
  updated: number;
  unchanged: number;
  conflicts: readonly { code: string; reason: "source" | "work" | "missing" }[];
};

export const SUPPORT_EMAIL = "support@releasekit.app";
export function supportHref(from: UnifiedServiceId): string {
  return `${ACCOUNT_ORIGIN}/app/support?from=${from}`;
}
/** Exact existing notice from account's intent navigator. The caller must display it before AI submission. */
export const AI_NAVIGATION_NOTICE =
  "入力文と固定の画面説明をCloudflare Workers AIへ送信します。accountは入力文を保存しません。個人情報や秘密は入力しないでください。AIを使わず、メニューからも設定画面を開けます。";

/** Existing account intent navigator wire DTOs; AI returns screen IDs, never URLs. */
export const SETTINGS_SCREEN_IDS = [
  "account.profile",
  "account.security",
  "account.integrations",
  "circles.list",
  "circle.members",
  "circle.invitations",
  "circle.permissions",
  "circle.works",
  "circle.integrations",
  "circle.settings",
  "work.settings",
] as const;
export type SettingsScreenId = (typeof SETTINGS_SCREEN_IDS)[number];
export type IntentNavigationStatus =
  { enabled: true } | { enabled: false; reason: "not_configured" };
export type IntentNavigationRequest = {
  text: string;
  circleId?: string;
  workId?: string;
};
export type IntentNavigationResult = {
  requestId: string;
  outcome: "screen" | "none" | "undetermined";
  screenIds: SettingsScreenId[];
};
export type IntentNavigationSelectionRequest = {
  requestId: string;
  screenId: SettingsScreenId;
  circleId?: string;
  workId?: string;
};
export type IntentNavigationSelection = {
  screenId: SettingsScreenId;
  path: string;
};
export type InternalIntentNavigationRequest = AccountSessionIdentity &
  IntentNavigationRequest;
export type InternalIntentSelectionRequest = AccountSessionIdentity &
  IntentNavigationSelectionRequest;
