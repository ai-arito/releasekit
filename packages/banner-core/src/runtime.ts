import type { CurrentFrame } from "./work-language-wire";
import type { LanguageWindow } from "./work-language-transport";

export type BannerPermission = "banner.view" | "banner.create" | "banner.update" | "banner.delete";
export type LinkPermission = "link.view" | "link.create" | "link.update" | "link.delete";

export type BannerAccountIdentity = {
  id: string;
  email: string;
  displayName: string;
  theme: "system" | "light" | "dark";
  developerMode?: boolean;
};

export type BannerAccountWork = {
  id: string;
  name: string;
  languageSettings: {
    primaryLocale: string;
    locales: string[];
  } | null;
};

export type BannerAuthorizedCircle = {
  id: string;
  name: string;
  role: "owner" | "admin" | "member" | "integration";
  permissions: BannerPermission[];
  works: BannerAccountWork[];
  workScoped?: boolean;
};

export type BannerAuthorizationContext = {
  account: BannerAccountIdentity;
  circles: BannerAuthorizedCircle[];
};

export type ResolvedPublicWork = {
  id: string;
  circleId: string;
  languageSettings: { primaryLocale: string; locales: string[] } | null;
} | null;

export type ResolvedPublicCircle = {
  id: string;
  works: Array<{
    id: string;
    languageSettings: { primaryLocale: string; locales: string[] } | null;
  }>;
} | null;

export type BannerCacheFlushOptions = {
  waitUntil?: (promise: Promise<unknown>) => void;
  purgeTags?: (tags: string[]) => Promise<{ success: boolean; errors?: unknown }>;
};

export type BannerFlushResult =
  | { outcome: "idle" }
  | { outcome: "purged"; tags: number }
  | { outcome: "failed"; tags: number };

export type BannerRuntime = {
  db: D1Database;
  media: R2Bucket;
  publicOrigin: string;
  publicMediaOrigin?: string;
  previewPathPrefix: string;
  maxMediaBytes: number;
  maxCircleMediaBytes: number;
  maxGlobalMediaBytes: number;
  limitOperation: (key: string) => Promise<void>;
  flushPublicCachePurges: (options?: BannerCacheFlushOptions) => void;
  flushPublicCachePurgesSync: () => Promise<BannerFlushResult>;
  resolvePublicWork?: (workId: string) => Promise<ResolvedPublicWork>;
  resolvePublicCircle?: (circleId: string) => Promise<ResolvedPublicCircle>;
  invalidatePublicWorkCache?: (target: { workId: string } | { circleId: string }) => void;
  currentAccountWorkLanguages: (
    scope: { circleId: string; workId: string },
    window: LanguageWindow,
  ) => Promise<CurrentFrame>;
};
