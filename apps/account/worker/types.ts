import type { loadAuthorizationRows } from "./core/service-access";
import type { CircleRole, DefaultHomeService } from "../shared/account-types";
export type { CircleRole } from "../shared/account-types";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type {
  ClipIngestRpcResult,
  ClipPluginConfig,
  ClipProjectScope,
  ClipProjectSettingsPatch,
  DsnSetupInfo,
  EngineId,
  ProjectSetup,
  SymbolUploadTokenResult,
} from "@service-arito/clip-core/worker";

export type OAuthProvider = "google" | "discord" | "github";
export type AuthenticationMethod = "passkey" | OAuthProvider | "email";

export type OAuthSecrets = {
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  DISCORD_CLIENT_ID: string;
  DISCORD_CLIENT_SECRET: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
};

export type RateLimitBindings = {
  AUTH_IP_LIMITER: RateLimit;
  OAUTH_REGISTER_IP_LIMITER: RateLimit;
  OAUTH_REGISTER_GLOBAL_LIMITER: RateLimit;
  SSO_TOKEN_IP_LIMITER: RateLimit;
  INTEGRATION_TOKEN_IP_LIMITER: RateLimit;
  INTENT_NAV_USER_LIMITER: RateLimit;
  LOGSET_OPERATION_LIMITER: RateLimit;
  BANNER_OPERATION_LIMITER: RateLimit;
  LI1_OPERATION_LIMITER: RateLimit;
  LI1_READ_LIMITER: RateLimit;
  LI1_AI_SEARCH_LIMITER: RateLimit;
  CLIP_SYMBOL_UPLOAD_LIMITER: RateLimit;
};

export type ClipIngestRpcBinding = {
  getProjectSetup(scope: ClipProjectScope): Promise<ClipIngestRpcResult<ProjectSetup>>;
  updateProjectSettings(scope: ClipProjectScope, patch: ClipProjectSettingsPatch): Promise<ClipIngestRpcResult<ProjectSetup>>;
  rotateIngestToken(scope: ClipProjectScope): Promise<ClipIngestRpcResult<ProjectSetup>>;
  getProjectDsnSetup(scope: ClipProjectScope): Promise<ClipIngestRpcResult<DsnSetupInfo>>;
  rotateProjectDsnKey(scope: ClipProjectScope): Promise<ClipIngestRpcResult<{ dsn: DsnSetupInfo; setup: ProjectSetup }>>;
  getProjectPluginConfig(scope: ClipProjectScope): Promise<ClipIngestRpcResult<ClipPluginConfig>>;
  sendTestError(scope: ClipProjectScope, engine: EngineId): Promise<ClipIngestRpcResult<Readonly<{
    issueId: string;
    eventId: string;
    externalId: string;
    acceptance: "duplicate" | "sampled_out" | "stored" | "updated";
  }>>>;
  resymbolicateIssue(scope: ClipProjectScope, issueId: string): Promise<ClipIngestRpcResult<unknown>>;
  issueSymbolUploadToken(scope: ClipProjectScope, ttlSeconds?: number): Promise<ClipIngestRpcResult<SymbolUploadTokenResult>>;
};

export type PublicEdgePurgeBinding = {
  purgeTags(tags: string[]): Promise<{ success: boolean; errors?: unknown }>;
};

export type UnifiedEdgeFlushResult =
  | { outcome: "idle" }
  | { outcome: "purged"; tags: number; bannerTags?: number; logsetTags?: number }
  | { outcome: "failed"; tags: number };

export type BannerPublicEdgeBinding = PublicEdgePurgeBinding & {
  flushPublicCachePurges?: () => Promise<UnifiedEdgeFlushResult>;
};
export type Li1PublicEdgeBinding = PublicEdgePurgeBinding;

export type Bindings = Env & OAuthSecrets & RateLimitBindings & {
  LOGSET_DB: D1Database;
  LOGSET_PUBLIC_ORIGIN: string;
  BANNER_DB: D1Database;
  BANNER_MEDIA: R2Bucket;
  BANNER_PUBLIC_ORIGIN: string;
  BANNER_PUBLIC_MEDIA_ORIGIN?: string;
  BANNER_MAX_MEDIA_BYTES: string;
  BANNER_MAX_CIRCLE_MEDIA_BYTES: string;
  BANNER_MAX_GLOBAL_MEDIA_BYTES: string;
  BANNER_PUBLIC?: BannerPublicEdgeBinding;
  LI1_DB: D1Database;
  LI1_SHORT_ORIGIN: string;
  LI1_PUBLIC_ORIGIN: string;
  LI1_AI_SEARCH_ENABLED: string;
  LI1_AI_SEARCH_MONTHLY_INPUT_TOKENS: string;
  LI1_AI_SEARCH_DAILY_INPUT_TOKENS: string;
  LI1_PUBLIC?: Li1PublicEdgeBinding;
  CLIP_DB: D1Database;
  CLIP_EVENTS: R2Bucket;
  CLIP_SYMBOLS: R2Bucket;
  CLIP_PUBLIC_ORIGIN: string;
  CLIP_MAX_SYMBOLS_BYTES: string;
  CLIP_PROJECT_SYMBOLS_MAX_BYTES: string;
  CLIP_DAILY_R2_PUT_LIMIT: string;
  CLIP_INGEST?: ClipIngestRpcBinding;
  OAUTH_PROVIDER: OAuthHelpers;
  EMAIL_VERIFICATION_ORIGIN_TRIAL_TOKEN?: string;
  INTERNAL_STAFF_CIRCLE_ID?: string;
  INTERNAL_NAV_ITEMS_JSON?: string;
  BOT_EMAIL?: SendEmail;
  BOT_MAIL_DOMAIN?: string;
  BOT_MAIL_OWNER_USER_ID?: string;
};

export type UserRow = {
  id: string;
  email: string;
  email_verified_at: number;
  display_name: string;
  avatar_key: string | null;
  theme: "system" | "light" | "dark";
  developer_mode: number;
  default_home_service: DefaultHomeService;
  status: "active" | "deletion_requested" | "deleted";
  webauthn_user_id: string;
  created_at: number;
  updated_at: number;
  deletion_requested_at: number | null;
};

export type SessionRow = {
  id: string;
  user_id: string;
  token_hash: string;
  device_name: string;
  user_agent: string;
  country: string | null;
  created_at: number;
  last_used_at: number;
  expires_at: number;
  absolute_expires_at: number;
  revoked_at: number | null;
  authentication_method: AuthenticationMethod | null;
};

export type AppEnv = {
  Bindings: Bindings;
  Variables: {
    requestId: string;
    user: UserRow;
    session: SessionRow;
    serviceRows?: Awaited<ReturnType<typeof loadAuthorizationRows>>;
  };
};



export type CircleMembershipRow = {
  circle_id: string;
  user_id: string;
  role: CircleRole;
  joined_at: number;
};
