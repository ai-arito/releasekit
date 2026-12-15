import type { ServiceCatalogItem } from "../shared/services";
import type { ClipPermission } from "../shared/clip-permissions";
import type { SymbolicatorContainer } from "./core/symbolicator-container";

export type { ClipPermission };

export type AccountIdentity = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  theme: "system" | "light" | "dark";
  developerMode: boolean;
};

export type AuthorizedWork = { id: string; name: string };
export type AuthorizedCircle = {
  id: string;
  name: string;
  role: "owner" | "admin" | "member" | "integration";
  permissions: ClipPermission[];
  workScoped?: boolean;
  works: AuthorizedWork[];
};

export type SessionWork = AuthorizedWork & { iconUrl: string | null };
export type SessionCircle = Omit<AuthorizedCircle, "works"> & {
  iconUrl: string | null;
  works: SessionWork[];
};

export type SidebarSwitchIcon =
  | "workspace"
  | "issue"
  | "timer"
  | "library"
  | "chart"
  | "tool"
  | "grid"
  | "account";

export type SidebarSwitchLink = {
  label: string;
  href: string;
  icon?: SidebarSwitchIcon;
};

export type AccountAuthorization = {
  kind: "account";
  account: AccountIdentity;
  accountSessionId: string;
  services: ServiceCatalogItem[];
  circles: SessionCircle[];
  workspaceSwitch?: SidebarSwitchLink;
};

export type HubCallerAuthorization = {
  account: AccountIdentity;
  circles: AuthorizedCircle[];
};

export type SessionRow = {
  id: string;
  user_id: string;
  account_session_id: string;
  token_hash: string;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
};

export type IngestQueueMessage = {
  kind: "sentry_envelope" | "sentry_store";
  projectId: string;
  circleId: string;
  rawKey: string;
  eventId: string;
  receivedAt: number;
  contentType: string;
  userAgent?: string;
};

type OptionalV3BindingNames =
  | "CLIP_INGEST_RAW"
  | "CLIP_EVENTS"
  | "CLIP_SYMBOLS"
  | "CLIP_INGEST_QUEUE"
  | "CLIP_METRICS"
  | "SYMBOLICATOR"
  | "INGEST_GLOBAL_LIMITER"
  | "SYMBOL_UPLOAD_LIMITER"
  | "INGEST_SESSION_LIMITER"
  | "INGEST_FEEDBACK_LIMITER";

export type Bindings = Omit<Env, OptionalV3BindingNames | "REDIRECT_APP_TO_ACCOUNT"> & {
  SERVICE_EMERGENCY_STOP?: "true" | "false";
  REDIRECT_APP_TO_ACCOUNT?: string;
  TOKEN_ENCRYPTION_KEY: string;
  AI?: Ai;
  AI_EXPLAIN_ENABLED?: string;
  AI_EXPLAIN_MODEL?: string;
  AI_EXPLAIN_DAILY_LIMIT?: string;
  AI_EXPLAIN_DAILY_NEURON_LIMIT?: string;
  CLIP_DAILY_QUEUE_LIMIT?: string;
  CLIP_PROJECT_DAILY_QUEUE_LIMIT?: string;
  CLIP_DAILY_R2_PUT_LIMIT?: string;
  CLIP_DAILY_STORED_EVENT_LIMIT?: string;
  CLIP_DAILY_CONTAINER_GIB_S_LIMIT?: string;
  CLIP_MONTHLY_CONTAINER_GIB_S_LIMIT?: string;
  CLIP_MAX_SYMBOLS_BYTES?: string;
  CLIP_PROJECT_SYMBOLS_MAX_BYTES?: string;
  CLIP_MAX_EVENTS_BYTES?: string;
  CLIP_MAX_RAW_BYTES?: string;
  CLIP_DAILY_FEEDBACK_LIMIT?: string;
  CLIP_PROJECT_DAILY_FEEDBACK_LIMIT?: string;
  INGEST_GLOBAL_LIMITER?: RateLimit;
  SYMBOL_UPLOAD_LIMITER?: RateLimit;
  INGEST_SESSION_LIMITER?: RateLimit;
  INGEST_FEEDBACK_LIMITER?: RateLimit;
  CLIP_INGEST_RAW?: R2Bucket;
  CLIP_EVENTS?: R2Bucket;
  CLIP_SYMBOLS?: R2Bucket;
  CLIP_INGEST_QUEUE?: Queue<IngestQueueMessage>;
  CLIP_METRICS?: AnalyticsEngineDataset;
  SYMBOLICATOR?: DurableObjectNamespace<SymbolicatorContainer>;
  SYMBOLICATOR_URL?: string;
};

export type AppEnv = {
  Bindings: Bindings;
  Variables: {
    requestId: string;
    session: SessionRow;
    authorization: AccountAuthorization;
  };
};
