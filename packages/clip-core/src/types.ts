import type { ClipPermission } from "./clip-permissions";
import type { DsnSetupInfo, EngineId, ProjectSetup, SymbolUploadTokenResult } from "./clip-sentry";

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

export type HubCallerAuthorization = {
  account: AccountIdentity;
  circles: AuthorizedCircle[];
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

export type ClipProjectScope = Readonly<{ circleId: string; projectId: string }>;

export type ClipIngestRpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code: string; message: string; details?: unknown };

export type ClipProjectSettingsPatch = {
  enabled?: boolean;
  retainRawMinidump?: boolean;
  usePublicSymbols?: boolean;
  aiExplainEnabled?: boolean;
  spikeThresholdPerMin?: number;
};

export type ClipPluginConfig = Readonly<{
  projectId: string;
  ingestToken: string;
  endpoint: string;
  publicKey?: string;
  dsn?: string;
  envelopeEndpoint?: string;
  storeEndpoint?: string;
}>;

export type ClipIngestBridge = {
  getProjectSetup: (scope: ClipProjectScope) => Promise<ProjectSetup>;
  updateProjectSettings: (scope: ClipProjectScope, patch: ClipProjectSettingsPatch) => Promise<ProjectSetup>;
  rotateIngestToken: (scope: ClipProjectScope) => Promise<ProjectSetup>;
  getProjectDsnSetup: (scope: ClipProjectScope) => Promise<DsnSetupInfo>;
  rotateProjectDsnKey: (scope: ClipProjectScope) => Promise<{ dsn: DsnSetupInfo; setup: ProjectSetup }>;
  getProjectPluginConfig: (scope: ClipProjectScope) => Promise<ClipPluginConfig>;
  sendTestError: (scope: ClipProjectScope, engine: EngineId) => Promise<Readonly<{
    issueId: string;
    eventId: string;
    externalId: string;
    acceptance: "duplicate" | "sampled_out" | "stored" | "updated";
  }>>;
  resymbolicateIssue: (scope: ClipProjectScope, issueId: string) => Promise<unknown>;
  issueSymbolUploadToken: (scope: ClipProjectScope, ttlSeconds?: number) => Promise<SymbolUploadTokenResult>;
};

export type ClipEnv = {
  DB: D1Database;
  APP_ORIGIN: string;
  LOGSET_PUBLIC_ORIGIN: string;
  ACCOUNT_ORIGIN: string;
  SERVICE_EMERGENCY_STOP?: "true" | "false";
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
  SYMBOLICATOR?: DurableObjectNamespace;
  SYMBOLICATOR_URL?: string;
  clipIngestBridge?: ClipIngestBridge;
};
