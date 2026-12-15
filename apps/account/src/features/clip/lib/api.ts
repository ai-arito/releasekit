import {
  formatFeedbackForAi,
  type AttachmentPreviewResult,
  type CrashCategory,
  type DebugFileSummary,
  type DebugFileType,
  type DsnSetupInfo,
  type EngineId,
  type ErrorEventRecord,
  type FeedbackListResponse,
  type FeedbackReportDetail,
  type FeedbackReportSummary,
  type HourlyTrendPoint,
  type IssueDetail,
  type IssueSort,
  type IssueStatus,
  type IssueSummary,
  type ProjectSetup,
  type ReleaseHealthSummary,
  type StackFrame,
  type SymbolUploadTokenResult,
  type SymbolicationStatus,
} from "@service-arito/clip-core/browser";
import { apiFetch } from "./api-activity";

export class ClipApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ClipApiError";
  }
}

const sessionListeners = new Set<() => void>();
export function onSessionExpired(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}
export function notifySessionExpired(): void {
  for (const listener of sessionListeners) listener();
}

const cacheClearListeners = new Set<() => void>();
export function onClipApiCachesCleared(listener: () => void): () => void {
  cacheClearListeners.add(listener);
  return () => {
    cacheClearListeners.delete(listener);
  };
}

const SWR_TTL_MS = 30_000;
type CacheEntry<T> = { data: T; at: number };

let cacheEpoch = 0;
let projectsOverviewCache: (CacheEntry<{ projects: ProjectOverviewItem[] }> & { projectIds: string }) | null = null;
const setupCache = new Map<string, CacheEntry<ProjectSetup>>();
const issuesCache = new Map<string, CacheEntry<IssueListResponse>>();
const issueDetailCache = new Map<string, CacheEntry<IssueDetail>>();
const feedbackListCache = new Map<string, CacheEntry<FeedbackListResponse>>();
const feedbackDetailCache = new Map<string, CacheEntry<FeedbackReportDetail>>();
export type ReleaseHealthResponse = {
  releases: ReleaseHealthSummary[];
  hourlyTrend?: HourlyTrendPoint[];
};

const releasesCache = new Map<string, CacheEntry<ReleaseHealthResponse>>();

function fresh<T>(entry: CacheEntry<T> | null | undefined): T | null {
  if (!entry) return null;
  return Date.now() - entry.at < SWR_TTL_MS ? entry.data : null;
}

export function clearClipApiCaches(): void {
  cacheEpoch += 1;
  projectsOverviewCache = null;
  setupCache.clear();
  issuesCache.clear();
  issueDetailCache.clear();
  feedbackListCache.clear();
  feedbackDetailCache.clear();
  releasesCache.clear();
  for (const listener of cacheClearListeners) listener();
}

export function invalidateProjectCaches(projectId: string): void {
  projectsOverviewCache = null;
  for (const key of releasesCache.keys()) {
    if (key.startsWith(`${projectId}|`)) releasesCache.delete(key);
  }
  for (const key of issuesCache.keys()) {
    if (key.startsWith(`${projectId}|`)) issuesCache.delete(key);
  }
  for (const key of issueDetailCache.keys()) {
    if (key.startsWith(`${projectId}|`)) issueDetailCache.delete(key);
  }
  for (const key of feedbackListCache.keys()) {
    if (key.startsWith(`${projectId}|`)) feedbackListCache.delete(key);
  }
  for (const key of feedbackDetailCache.keys()) {
    if (key.startsWith(`${projectId}|`)) feedbackDetailCache.delete(key);
  }
}

export type IssuesFilterParams = {
  status?: IssueStatus | "all";
  engine?: EngineId | "";
  environment?: string;
  crashCategory?: CrashCategory | "";
  version?: string;
  os?: string;
  gpu?: string;
  tag?: string;
  query?: string;
  sort?: IssueSort;
  limit?: number;
  offset?: number;
};

function issuesCacheKey(projectId: string, filters: IssuesFilterParams): string {
  return `${projectId}|${issueSearchParams(filters)}`;
}

export function peekProjectsOverview(projectIds: string): { projects: ProjectOverviewItem[] } | null {
  return projectsOverviewCache?.projectIds === projectIds ? fresh(projectsOverviewCache) : null;
}

export function peekProjectSetup(projectId: string): ProjectSetup | null {
  return fresh(setupCache.get(projectId));
}

export function peekReleaseHealth(projectId: string, environment = ""): ReleaseHealthResponse | null {
  return fresh(releasesCache.get(`${projectId}|${environment.trim()}`));
}

export type FeedbackFilterParams = {
  status?: IssueStatus | "all";
  environment?: string;
  query?: string;
  limit?: number;
  offset?: number;
};

function feedbackCacheKey(projectId: string, filters: FeedbackFilterParams): string {
  return `${projectId}|${filters.status ?? ""}|${filters.environment ?? ""}|${filters.query?.trim() ?? ""}|${filters.limit ?? ""}|${filters.offset ?? ""}`;
}

export function peekFeedbackList(
  projectId: string,
  filters: FeedbackFilterParams,
): FeedbackListResponse | null {
  return fresh(feedbackListCache.get(feedbackCacheKey(projectId, filters)));
}

export function peekFeedbackDetail(projectId: string, feedbackId: string): FeedbackReportDetail | null {
  return fresh(feedbackDetailCache.get(`${projectId}|${feedbackId}`));
}

export function writeFeedbackDetailCache(
  projectId: string,
  feedbackId: string,
  detail: FeedbackReportDetail,
): void {
  feedbackDetailCache.set(`${projectId}|${feedbackId}`, { data: detail, at: Date.now() });
}

export function peekIssues(
  projectId: string,
  filters: IssuesFilterParams,
): IssueListResponse | null {
  return fresh(issuesCache.get(issuesCacheKey(projectId, filters)));
}

export function peekIssueDetail(projectId: string, issueId: string): IssueDetail | null {
  return fresh(issueDetailCache.get(`${projectId}|${issueId}`));
}

export function writeIssueDetailCache(projectId: string, issueId: string, detail: IssueDetail): void {
  issueDetailCache.set(`${projectId}|${issueId}`, { data: detail, at: Date.now() });
}

async function requestJson<T>(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const response = await apiFetch(path, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    signal: init.signal,
    ...(init.body !== undefined
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(init.body),
        }
      : {}),
  });
  if (response.status === 401) {
    notifySessionExpired();
    throw new ClipApiError(401, "AUTHENTICATION_REQUIRED", "ログインの有効期限が切れました。");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ClipApiError(response.status, "INVALID_RESPONSE", "サーバーの応答を確認できませんでした。");
  }
  if (!response.ok) {
    const err = (payload as { error?: { code?: string; message?: string } })?.error;
    throw new ClipApiError(
      response.status,
      err?.code ?? "REQUEST_FAILED",
      err?.message ?? "処理を完了できませんでした。",
    );
  }
  return (payload as { data: T }).data;
}

export type ProjectOverviewItem = {
  circleId: string;
  circleName: string;
  projectId: string;
  name: string;
  enabled: boolean;
  openIssues: number;
  totalOccurrences: number;
  lastSeenAt: number | null;
};

export async function fetchProjectsOverview(projectIds: string, signal?: AbortSignal) {
  const epoch = cacheEpoch;
  const data = await requestJson<{ projects: ProjectOverviewItem[] }>(`/api/v1/clip/projects?projectIds=${encodeURIComponent(projectIds)}`, { signal });
  if (epoch === cacheEpoch) {
    projectsOverviewCache = { projectIds, data, at: Date.now() };
  }
  return data;
}

export async function fetchProjectSetup(projectId: string, signal?: AbortSignal) {
  const epoch = cacheEpoch;
  const data = await requestJson<ProjectSetup>(`/api/v1/clip/projects/${encodeURIComponent(projectId)}/setup`, { signal });
  if (epoch === cacheEpoch) {
    setupCache.set(projectId, { data, at: Date.now() });
  }
  return data;
}

export type ProjectSettingsPatch = {
  enabled?: boolean;
  retainRawMinidump?: boolean;
  usePublicSymbols?: boolean;
  aiExplainEnabled?: boolean;
  spikeThresholdPerMin?: number;
};

export async function saveProjectSettings(
  projectId: string,
  patch: boolean | ProjectSettingsPatch,
) {
  const epoch = cacheEpoch;
  const body: ProjectSettingsPatch = typeof patch === "boolean" ? { enabled: patch } : patch;
  const data = await requestJson<ProjectSetup>(`/api/v1/clip/projects/${encodeURIComponent(projectId)}/setup`, {
    method: "PATCH",
    body,
  });
  if (epoch === cacheEpoch) {
    setupCache.set(projectId, { data, at: Date.now() });
    projectsOverviewCache = null;
  }
  return data;
}

export async function fetchDebugFiles(projectId: string, signal?: AbortSignal) {
  return requestJson<{ files: DebugFileSummary[] }>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/symbols`,
    { signal },
  );
}

export async function uploadDebugFile(
  projectId: string,
  input: {
    file: File;
    release?: string;
    debugId?: string;
    fileType?: DebugFileType;
  },
) {
  const form = new FormData();
  const fileBytes = await input.file.arrayBuffer();
  form.append(
    "file",
    new Blob([fileBytes], { type: input.file.type || "application/octet-stream" }),
    input.file.name,
  );
  if (input.release?.trim()) form.append("release", input.release.trim());
  if (input.debugId?.trim()) form.append("debugId", input.debugId.trim());
  if (input.fileType) form.append("fileType", input.fileType);

  const response = await apiFetch(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/symbols/dif`,
    {
      method: "POST",
      credentials: "same-origin",
      body: form,
    },
  );
  if (response.status === 401) {
    notifySessionExpired();
    throw new ClipApiError(401, "AUTHENTICATION_REQUIRED", "ログインの有効期限が切れました。");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ClipApiError(response.status, "INVALID_RESPONSE", "サーバーの応答を確認できませんでした。");
  }
  if (!response.ok) {
    const err = (payload as { error?: { code?: string; message?: string } })?.error;
    throw new ClipApiError(
      response.status,
      err?.code ?? "REQUEST_FAILED",
      err?.message ?? "シンボルのアップロードに失敗しました。",
    );
  }
  return (payload as { data: DebugFileSummary }).data;
}

export async function resymbolicateIssueApi(projectId: string, issueId: string) {
  const data = await requestJson<{
    issueId: string;
    eventId: string;
    symbolicationStatus: SymbolicationStatus;
    missingDebugIds: string[];
    frames: StackFrame[];
    crashCategory: CrashCategory;
  }>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(issueId)}/resymbolicate`,
    { method: "POST" },
  );
  invalidateProjectCaches(projectId);
  return data;
}

export async function rotateProjectToken(projectId: string) {
  const epoch = cacheEpoch;
  const data = await requestJson<ProjectSetup>(`/api/v1/clip/projects/${encodeURIComponent(projectId)}/token/rotate`, {
    method: "POST",
  });
  if (epoch === cacheEpoch) {
    setupCache.set(projectId, { data, at: Date.now() });
  }
  return data;
}

export async function fetchProjectDsn(projectId: string, signal?: AbortSignal) {
  return requestJson<DsnSetupInfo>(`/api/v1/clip/projects/${encodeURIComponent(projectId)}/dsn`, { signal });
}

export async function rotateProjectDsn(projectId: string) {
  const epoch = cacheEpoch;
  const data = await requestJson<DsnSetupInfo & { setup: ProjectSetup }>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/dsn/rotate`,
    { method: "POST" },
  );
  if (epoch === cacheEpoch && data.setup) {
    setupCache.set(projectId, { data: data.setup, at: Date.now() });
  }
  return data;
}

export async function fetchReleaseHealth(
  projectId: string,
  environment?: string,
  signal?: AbortSignal,
) {
  const epoch = cacheEpoch;
  const trimmedEnv = environment?.trim() ?? "";
  const qs = trimmedEnv ? `?environment=${encodeURIComponent(trimmedEnv)}` : "";
  const data = await requestJson<ReleaseHealthResponse>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/releases${qs}`,
    { signal },
  );
  if (epoch === cacheEpoch) {
    releasesCache.set(`${projectId}|${trimmedEnv}`, { data, at: Date.now() });
  }
  return data;
}

export async function fetchAttachmentPreview(
  projectId: string,
  eventId: string,
  filename: string,
  signal?: AbortSignal,
) {
  return requestJson<AttachmentPreviewResult>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/events/${encodeURIComponent(eventId)}/attachments/${encodeURIComponent(filename)}/preview`,
    { signal },
  );
}

export async function createSymbolUploadToken(projectId: string) {
  return requestJson<SymbolUploadTokenResult>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/symbols/upload-token`,
    { method: "POST" },
  );
}

export async function linkReleaseChangelogApi(
  projectId: string,
  version: string,
  payload: {
    environment?: string;
    logsetEntryId?: string;
    logsetUrl: string;
    logsetTitle?: string;
  },
) {
  const data = await requestJson<ReleaseHealthSummary>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/releases/${encodeURIComponent(version)}/logset`,
    { method: "PUT", body: payload },
  );
  for (const key of releasesCache.keys()) {
    if (key.startsWith(`${projectId}|`)) releasesCache.delete(key);
  }
  return data;
}

export function eventAttachmentDownloadUrl(projectId: string, eventId: string, filename: string): string {
  return `/api/v1/clip/projects/${encodeURIComponent(projectId)}/events/${encodeURIComponent(eventId)}/attachments/${encodeURIComponent(filename)}`;
}

export async function triggerTestError(projectId: string, engine: EngineId) {
  const data = await requestJson<{ issueId: string; eventId: string; acceptance: string }>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/test-error`,
    { method: "POST", body: { engine } },
  );
  invalidateProjectCaches(projectId);
  return data;
}

export function pluginDownloadUrl(
  projectId: string,
  target: "rpgmaker" | "tyrano-zip" | "tyrano-tbp",
  gameVersion: string,
): string {
  const params = new URLSearchParams();
  if (gameVersion.trim()) params.set("version", gameVersion.trim());
  const qs = params.toString();
  return `/api/v1/clip/projects/${encodeURIComponent(projectId)}/plugins/${target}${qs ? `?${qs}` : ""}`;
}

export type IssueListResponse = {
  items: IssueSummary[];
  total: number;
  counts: Record<IssueStatus, number>;
  engines?: EngineId[];
  environments?: string[];
  crashCategories?: CrashCategory[];
  versions?: string[];
  osList?: string[];
  gpuList?: string[];
  hasMore: boolean;
};

function issueSearchParams(filters: IssuesFilterParams) {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.engine) params.set("engine", filters.engine);
  if (filters.environment) params.set("environment", filters.environment);
  if (filters.crashCategory) params.set("crashCategory", filters.crashCategory);
  if (filters.version?.trim()) params.set("version", filters.version.trim());
  if (filters.os?.trim()) params.set("os", filters.os.trim());
  if (filters.gpu?.trim()) params.set("gpu", filters.gpu.trim());
  if (filters.tag?.trim()) params.set("tag", filters.tag.trim());
  if (filters.query?.trim()) params.set("query", filters.query.trim());
  if (filters.sort) params.set("sort", filters.sort);
  if (filters.limit !== undefined) params.set("limit", String(filters.limit));
  if (filters.offset !== undefined) params.set("offset", String(filters.offset));
  return params;
}

export async function fetchIssues(projectId: string, filters: IssuesFilterParams, signal?: AbortSignal) {
  const epoch = cacheEpoch;
  const qs = issueSearchParams(filters).toString();
  const data = await requestJson<IssueListResponse>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/issues${qs ? `?${qs}` : ""}`,
    { signal },
  );
  if (epoch === cacheEpoch) {
    issuesCache.set(issuesCacheKey(projectId, filters), { data, at: Date.now() });
  }
  return data;
}

export async function fetchIssueDetail(projectId: string, issueId: string, signal?: AbortSignal) {
  const epoch = cacheEpoch;
  const data = await requestJson<IssueDetail>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(issueId)}`,
    { signal },
  );
  if (epoch === cacheEpoch) {
    issueDetailCache.set(`${projectId}|${issueId}`, { data, at: Date.now() });
  }
  return data;
}

export async function patchIssue(
  projectId: string,
  issueId: string,
  patch: { status?: IssueStatus; note?: string },
) {
  const epoch = cacheEpoch;
  const data = await requestJson<IssueSummary>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(issueId)}`,
    { method: "PATCH", body: patch },
  );
  if (epoch === cacheEpoch) {
    projectsOverviewCache = null;
    for (const key of issuesCache.keys()) {
      if (key.startsWith(`${projectId}|`)) issuesCache.delete(key);
    }
    const existing = issueDetailCache.get(`${projectId}|${issueId}`);
    if (existing) {
      issueDetailCache.set(`${projectId}|${issueId}`, {
        data: { ...existing.data, issue: data },
        at: Date.now(),
      });
    }
  }
  return data;
}

export async function removeIssue(projectId: string, issueId: string) {
  const data = await requestJson<{ deleted: true; issueId: string }>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(issueId)}`,
    { method: "DELETE" },
  );
  invalidateProjectCaches(projectId);
  return data;
}

export const fetchEventDetail = (projectId: string, eventId: string, signal?: AbortSignal) =>
  requestJson<ErrorEventRecord>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/events/${encodeURIComponent(eventId)}`,
    { signal },
  );

export async function bulkUpdateIssuesApi(projectId: string, issueIds: readonly string[], status: IssueStatus) {
  const data = await requestJson<{ updatedIds: string[]; status: IssueStatus }>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/issues/bulk`,
    { method: "POST", body: { issueIds, status } },
  );
  invalidateProjectCaches(projectId);
  return data;
}

export function fetchAiExport(projectId: string, filters: IssuesFilterParams, signal: AbortSignal, issueIds?: readonly string[]) {
  const params = issueSearchParams(filters);
  params.delete("offset");
  if (issueIds) params.set("issueIds", issueIds.join(","));
  params.set("format", "markdown");
  params.set("includeIssueIds", "true");
  return requestJson<{ count: number; markdown: string; issueIds: string[] }>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/issues/export?${params}`,
    { signal },
  );
}

export async function fetchFeedbackList(
  projectId: string,
  filters: FeedbackFilterParams,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.environment) params.set("environment", filters.environment);
  if (filters.query?.trim()) params.set("query", filters.query.trim());
  if (filters.limit !== undefined) params.set("limit", String(filters.limit));
  if (filters.offset !== undefined) params.set("offset", String(filters.offset));
  const epoch = cacheEpoch;
  const qs = params.toString();
  const data = await requestJson<FeedbackListResponse>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/feedback${qs ? `?${qs}` : ""}`,
    { signal },
  );
  if (epoch === cacheEpoch) {
    feedbackListCache.set(feedbackCacheKey(projectId, filters), { data, at: Date.now() });
  }
  return data;
}

export async function fetchFeedbackDetail(projectId: string, feedbackId: string, signal?: AbortSignal) {
  const epoch = cacheEpoch;
  const data = await requestJson<FeedbackReportDetail>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/feedback/${encodeURIComponent(feedbackId)}`,
    { signal },
  );
  if (epoch === cacheEpoch) {
    feedbackDetailCache.set(`${projectId}|${feedbackId}`, { data, at: Date.now() });
  }
  return data;
}

export async function patchFeedbackReport(
  projectId: string,
  feedbackId: string,
  patch: { status?: IssueStatus; note?: string },
) {
  const epoch = cacheEpoch;
  const data = await requestJson<FeedbackReportSummary>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/feedback/${encodeURIComponent(feedbackId)}`,
    { method: "PATCH", body: patch },
  );
  if (epoch === cacheEpoch) {
    for (const key of feedbackListCache.keys()) {
      if (key.startsWith(`${projectId}|`)) feedbackListCache.delete(key);
    }
    const existing = feedbackDetailCache.get(`${projectId}|${feedbackId}`);
    if (existing) {
      feedbackDetailCache.set(`${projectId}|${feedbackId}`, {
        data: {
          ...existing.data,
          feedback: data,
          markdown: formatFeedbackForAi(data, existing.data.linkedIssue),
        },
        at: Date.now(),
      });
    }
  }
  return data;
}

export async function removeFeedbackReport(projectId: string, feedbackId: string) {
  const data = await requestJson<{ deleted: true; feedbackId: string }>(
    `/api/v1/clip/projects/${encodeURIComponent(projectId)}/feedback/${encodeURIComponent(feedbackId)}`,
    { method: "DELETE" },
  );
  for (const key of feedbackListCache.keys()) {
    if (key.startsWith(`${projectId}|`)) feedbackListCache.delete(key);
  }
  feedbackDetailCache.delete(`${projectId}|${feedbackId}`);
  return data;
}
