import { featureRequest, featureUrl } from "../../shared/api";
import { jsonBody } from "../../../lib/api";
import { onCacheClear } from "../../../lib/api-cache";
import {
  formatFeedbackForAi,
  type AttachmentPreviewResult,
  type CrashCategory,
  type DebugFileSummary,
  type DebugFileType,
  type DsnSetupInfo,
  type EngineId,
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
  for (const cache of projectCaches) cache.clear();
}

onCacheClear(clearClipApiCaches);

const projectCaches = [releasesCache, issuesCache, issueDetailCache, feedbackListCache, feedbackDetailCache];

function invalidateEntries(cache: Map<string, unknown>, projectId: string) {
  for (const key of cache.keys()) {
    if (key.startsWith(`${projectId}|`)) cache.delete(key);
  }
}

function invalidateProjectCaches(projectId: string): void {
  projectsOverviewCache = null;
  for (const cache of projectCaches) invalidateEntries(cache, projectId);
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
  return `${projectId}|${listSearchParams(filters)}`;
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

export type FeedbackFilterParams = Pick<IssuesFilterParams, "status" | "environment" | "query" | "limit" | "offset">;

function feedbackCacheKey(projectId: string, filters: FeedbackFilterParams): string {
  return `${projectId}|${filters.status ?? ""}|${filters.environment ?? ""}|${filters.query?.trim() ?? ""}|${filters.limit ?? ""}|${filters.offset ?? ""}`;
}

export function peekFeedbackList(
  projectId: string,
  filters: FeedbackFilterParams,
): FeedbackListResponse | null {
  return fresh(feedbackListCache.get(feedbackCacheKey(projectId, filters)));
}

export function peekIssues(
  projectId: string,
  filters: IssuesFilterParams,
): IssueListResponse | null {
  return fresh(issuesCache.get(issuesCacheKey(projectId, filters)));
}

function projectUrl(projectId: string) {
  return `/projects/${encodeURIComponent(projectId)}`;
}

async function fetchAndCache<T>(cache: Map<string, CacheEntry<T>>, key: string, path: string, signal?: AbortSignal) {
  const epoch = cacheEpoch;
  const data = await requestJson<T>(path, { signal });
  if (epoch === cacheEpoch) cache.set(key, { data, at: Date.now() });
  return data;
}

async function mutateProject<T>(projectId: string, path: string, init: { method: string; body?: unknown }) {
  const data = await requestJson<T>(path, init);
  invalidateProjectCaches(projectId);
  return data;
}

async function requestJson<T>(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const response = await featureRequest("clip", path, {
    method: init.method ?? "GET",
    signal: init.signal,
    ...(init.body !== undefined && jsonBody(init.body)),
  });
  return readResponse<T>(response, "処理を完了できませんでした。");
}

export function checkClipSession(response: Response) {
  if (response.status === 401) {
    notifySessionExpired();
    throw new ClipApiError(401, "AUTHENTICATION_REQUIRED", "ログインの有効期限が切れました。");
  }
}

async function readResponse<T>(response: Response, fallback: string): Promise<T> {
  checkClipSession(response);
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
      err?.message ?? fallback,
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
  const data = await requestJson<{ projects: ProjectOverviewItem[] }>(`/projects?projectIds=${encodeURIComponent(projectIds)}`, { signal });
  if (epoch === cacheEpoch) {
    projectsOverviewCache = { projectIds, data, at: Date.now() };
  }
  return data;
}

export async function fetchProjectSetup(projectId: string, signal?: AbortSignal) {
  return fetchAndCache(setupCache, projectId,
    `${projectUrl(projectId)}/setup`, signal);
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
  const data = await requestJson<ProjectSetup>(`${projectUrl(projectId)}/setup`, {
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
    `${projectUrl(projectId)}/symbols`,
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

  const response = await featureRequest("clip", `${projectUrl(projectId)}/symbols/dif`, { method: "POST", body: form });
  return readResponse<DebugFileSummary>(response, "シンボルのアップロードに失敗しました。");
}

export async function resymbolicateIssueApi(projectId: string, issueId: string) {
  return mutateProject<{
    issueId: string;
    eventId: string;
    symbolicationStatus: SymbolicationStatus;
    missingDebugIds: string[];
    frames: StackFrame[];
    crashCategory: CrashCategory;
  }>(projectId,
    `${projectUrl(projectId)}/issues/${encodeURIComponent(issueId)}/resymbolicate`,
    { method: "POST" },
  );
}

export async function fetchProjectDsn(projectId: string, signal?: AbortSignal) {
  return requestJson<DsnSetupInfo>(`${projectUrl(projectId)}/dsn`, { signal });
}

export async function rotateProjectDsn(projectId: string) {
  const epoch = cacheEpoch;
  const data = await requestJson<DsnSetupInfo & { setup: ProjectSetup }>(
    `${projectUrl(projectId)}/dsn/rotate`,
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
  const trimmedEnv = environment?.trim() ?? "";
  const qs = trimmedEnv ? `?environment=${encodeURIComponent(trimmedEnv)}` : "";
  return fetchAndCache(releasesCache, `${projectId}|${trimmedEnv}`,
    `${projectUrl(projectId)}/releases${qs}`, signal);
}

export async function fetchAttachmentPreview(
  projectId: string,
  eventId: string,
  filename: string,
  signal?: AbortSignal,
) {
  return requestJson<AttachmentPreviewResult>(
    `${projectUrl(projectId)}/events/${encodeURIComponent(eventId)}/attachments/${encodeURIComponent(filename)}/preview`,
    { signal },
  );
}

export async function createSymbolUploadToken(projectId: string) {
  return requestJson<SymbolUploadTokenResult>(
    `${projectUrl(projectId)}/symbols/upload-token`,
    { method: "POST" },
  );
}

export function eventAttachmentDownloadUrl(projectId: string, eventId: string, filename: string): string {
  return featureUrl("clip", `${projectUrl(projectId)}/events/${encodeURIComponent(eventId)}/attachments/${encodeURIComponent(filename)}`);
}

export async function triggerTestError(projectId: string, engine: EngineId) {
  return mutateProject<{ issueId: string; eventId: string; acceptance: string }>(projectId,
    `${projectUrl(projectId)}/test-error`,
    { method: "POST", body: { engine } },
  );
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

function listSearchParams(filters: IssuesFilterParams) {
  const params = new URLSearchParams();
  for (const key of ["status", "engine", "environment", "crashCategory"] as const) {
    const value = filters[key];
    if (value) params.set(key, value);
  }
  for (const key of ["version", "os", "gpu", "tag", "query"] as const) {
    const value = filters[key]?.trim();
    if (value) params.set(key, value);
  }
  if (filters.sort) params.set("sort", filters.sort);
  if (filters.limit !== undefined) params.set("limit", String(filters.limit));
  if (filters.offset !== undefined) params.set("offset", String(filters.offset));
  return params;
}

export async function fetchIssues(projectId: string, filters: IssuesFilterParams, signal?: AbortSignal) {
  const qs = listSearchParams(filters).toString();
  return fetchAndCache(issuesCache, issuesCacheKey(projectId, filters),
    `${projectUrl(projectId)}/issues${qs ? `?${qs}` : ""}`, signal);
}

export type Report = { status: IssueStatus; note: string };

function detailSource<Detail, Row extends Report>(
  resource: "issues" | "feedback", name: string, entries: Map<string, CacheEntry<Detail>>,
  row: (detail: Detail) => Row, update: (detail: Detail, row: Row) => Detail,
) {
  const isIssue = resource === "issues";
  const key = (project: string, id: string) => `${project}|${id}`;
  const url = (project: string, id: string) => `${projectUrl(project)}/${resource}/${encodeURIComponent(id)}`;
  function cache(project: string, id: string, data: Detail) {
    entries.set(key(project, id), { data, at: Date.now() });
  }
  return {
    name, isIssue, row, update, cache,
    peek: (project: string, id: string) => fresh(entries.get(key(project, id))),
    load: (project: string, id: string, signal?: AbortSignal) =>
      fetchAndCache(entries, key(project, id), url(project, id), signal),
    async patch(project: string, id: string, body: Partial<Report>) {
      const epoch = cacheEpoch;
      const result = await requestJson<Row>(url(project, id), { method: "PATCH", body });
      if (epoch === cacheEpoch) {
        if (isIssue) projectsOverviewCache = null;
        invalidateEntries(isIssue ? issuesCache : feedbackListCache, project);
        const previous = entries.get(key(project, id));
        if (previous) cache(project, id, update(previous.data, result));
      }
      return result;
    },
  };
}

export type DetailSource<Detail, Row extends Report> = ReturnType<typeof detailSource<Detail, Row>>;

export const issues = detailSource<IssueDetail, IssueSummary>(
  "issues", "エラー", issueDetailCache, detail => detail.issue, (detail, issue) => ({ ...detail, issue }),
);

export const feedbackReports = detailSource<FeedbackReportDetail, FeedbackReportSummary>(
  "feedback", "フィードバック", feedbackDetailCache, detail => detail.feedback,
  (detail, feedback) => ({ ...detail, feedback, markdown: formatFeedbackForAi(feedback, detail.linkedIssue) }),
);

export async function removeIssue(projectId: string, issueId: string) {
  return mutateProject<{ deleted: true; issueId: string }>(projectId,
    `${projectUrl(projectId)}/issues/${encodeURIComponent(issueId)}`,
    { method: "DELETE" },
  );
}

const issueUuid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;

export function parseMergeTargetInput(input: string, projectId: string, sourceId: string): string {
  const value = input.trim();
  const invalid = "エラー ID または詳細画面の URL を入力してください。";
  let id = value;
  if (!issueUuid.test(value)) {
    if (!/^(?:https?:\/\/|\/app\/|\?issue=)/i.test(value)) throw new Error(invalid);
    let url: URL;
    try {
      url = new URL(value, "https://releasekit.app");
    } catch {
      throw new Error(invalid);
    }
    const route = /^\/app\/(?:clip\/)?projects\/([^/]+)\/issues(?:\/([^/]+))?\/?$/.exec(url.pathname);
    if (!route && !value.startsWith("?issue=")) throw new Error(invalid);
    if (route && route[1] !== projectId) throw new Error("同じ作品のエラーを指定してください。");
    id = route?.[2] ?? url.searchParams.get("issue") ?? "";
    if (!issueUuid.test(id)) throw new Error(invalid);
  }
  if (id.toLowerCase() === sourceId.toLowerCase()) throw new Error("現在のエラーは統合先に指定できません。");
  return id.toLowerCase();
}

export async function mergeIssuesApi(projectId: string, targetIssueId: string, sourceIssueIds: readonly string[]) {
  return mutateProject<{ targetIssue: IssueSummary; mergedIds: string[] }>(projectId,
    `${projectUrl(projectId)}/issues/merge`,
    { method: "POST", body: { targetIssueId, sourceIssueIds } },
  );
}

export async function bulkUpdateIssuesApi(projectId: string, issueIds: readonly string[], status: IssueStatus) {
  return mutateProject<{ updatedIds: string[]; status: IssueStatus }>(projectId,
    `${projectUrl(projectId)}/issues/bulk`,
    { method: "POST", body: { issueIds, status } },
  );
}

export function fetchAiExport(projectId: string, filters: IssuesFilterParams, signal: AbortSignal, issueIds?: readonly string[]) {
  const params = listSearchParams(filters);
  params.delete("offset");
  if (issueIds) params.set("issueIds", issueIds.join(","));
  params.set("format", "markdown");
  params.set("includeIssueIds", "true");
  return requestJson<{ count: number; markdown: string; issueIds: string[] }>(
    `${projectUrl(projectId)}/issues/export?${params}`,
    { signal },
  );
}

export async function fetchFeedbackList(
  projectId: string,
  filters: FeedbackFilterParams,
  signal?: AbortSignal,
) {
  const { status, environment, query, limit, offset } = filters;
  const qs = listSearchParams({ status, environment, query, limit, offset }).toString();
  return fetchAndCache(feedbackListCache, feedbackCacheKey(projectId, filters),
    `${projectUrl(projectId)}/feedback${qs ? `?${qs}` : ""}`, signal);
}

export async function bulkUpdateFeedbackApi(projectId: string, feedbackIds: readonly string[], status: IssueStatus) {
  return mutateProject<{ updatedIds: string[]; status: IssueStatus }>(projectId,
    `${projectUrl(projectId)}/feedback/bulk`, { method: "POST", body: { action: "status", feedbackIds, status } },
  );
}

export async function bulkDeleteFeedbackApi(projectId: string, feedbackIds: readonly string[]) {
  return mutateProject<{ deletedIds: string[] }>(projectId,
    `${projectUrl(projectId)}/feedback/bulk`, { method: "POST", body: { action: "delete", feedbackIds } },
  );
}

export async function removeFeedbackReport(projectId: string, feedbackId: string) {
  const data = await requestJson<{ deleted: true; feedbackId: string }>(
    `${projectUrl(projectId)}/feedback/${encodeURIComponent(feedbackId)}`,
    { method: "DELETE" },
  );
  invalidateEntries(feedbackListCache, projectId);
  feedbackDetailCache.delete(`${projectId}|${feedbackId}`);
  return data;
}
