export type Li1Permission = "link.view" | "link.create" | "link.update" | "link.delete";

export type Li1AccountIdentity = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  theme: "system" | "light" | "dark";
  developerMode: boolean;
};

export type Li1AuthorizedCircle<Role extends string = "owner" | "admin" | "member" | "integration"> = {
  id: string;
  name: string;
  role: Role;
  permissions: Li1Permission[];
  works: Array<{ id: string; name: string }>;
  workScoped?: boolean;
};

export type Li1AuthorizationContext = {
  account: Li1AccountIdentity;
  circles: Array<Li1AuthorizedCircle>;
};

export type Li1PurgeResult = { success: boolean; errors?: unknown };
export type Li1PurgeTags = (tags: string[]) => Promise<Li1PurgeResult>;

export type Li1FlushResult =
  | { outcome: "idle" }
  | { outcome: "purged"; tags: number }
  | { outcome: "failed"; tags: number };

export type Li1CacheFlushOptions = {
  purgeTags?: Li1PurgeTags;
  waitUntil?: (promise: Promise<unknown>) => void;
};

export type Li1AiRunner = {
  run(model: string, inputs: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>;
};

export type Li1Runtime = {
  db: D1Database;
  ai?: Li1AiRunner;
  shortOrigin: string;
  publicOrigin: string;
  bannerPublicOrigin: string;
  logsetPublicOrigin: string;
  aiSearchEnabled: boolean;
  aiSearchMonthlyInputTokens: number;
  aiSearchDailyInputTokens: number;
  limitOperation: (key: string) => Promise<void>;
  limitRead: (key: string) => Promise<void>;
  limitAiSearch: (key: string) => Promise<void>;
  flushPublicCachePurges: (options?: Li1CacheFlushOptions) => void;
  flushPublicCachePurgesSync?: () => Promise<Li1FlushResult>;
};
