import {
  MAX_EVENTS_PER_ISSUE,
  buildCulprit,
  buildFingerprintInputV3,
  buildIssueTitle,
  buildPlainIssuePresentation,
  classifyCrashCategory,
  isInAppFrameForEngine,
  normalizeFrameFilePath,
  scrubPiiText,
  type CrashCategory,
  type DebugFileSummary,
  type DebugFileType,
  type EngineContext,
  type EngineId,
  type EventAttachmentMeta,
  type EventThreadRecord,
  type FullEventPayload,
  type IssueStatus,
  type MissingSymbolSummary,
  type StackFrame,
  type SymbolicatedModuleRecord,
  type SymbolicatedSystemInfo,
  type SymbolicationStatus,
} from "./clip-sentry";
import {
  DEFAULT_DAILY_R2_PUT_LIMIT,
  DEFAULT_MAX_EVENTS_BYTES,
  DEFAULT_MAX_RAW_BYTES,
  acquireIsolateLease,
  enqueueR2DeletionStatements,
  parsePositiveIntEnv,
  releaseR2Bytes,
  reserveContainerBudget,
  reserveR2Bytes,
  type BudgetR2Bucket,
} from "./budget-governor";
import { now, sha256Hex } from "./crypto";
import { ApiError } from "./http";
import { applyIl2CppReverseMapping, parseIl2CppLineMap, type ParsedIl2CppLineMap } from "./il2cpp-map";
import { parseSourceMapV3, symbolicateJsFrames } from "./sourcemap";
import {
  buildMergeIssueFacetStatements,
  buildMoveEventFacetStatements,
  buildUpgradeOsFacetStatements,
  extractEventFacets,
  normalizeOsFacetValue,
  type IssueFacetRow,
} from "./issue-facets";
import { issueSymbolProxyToken, normalizeDebugIdKey } from "./symbol-proxy";
import type { ClipEnv } from "./types";

export type SymbolicatorScope = Readonly<{ circleId: string; projectId: string }>;

export type SymbolicatorEnv = Pick<
  ClipEnv,
  | "DB"
  | "TOKEN_ENCRYPTION_KEY"
  | "APP_ORIGIN"
  | "CLIP_INGEST_RAW"
  | "CLIP_EVENTS"
  | "CLIP_SYMBOLS"
  | "SYMBOLICATOR"
  | "SYMBOLICATOR_URL"
  | "CLIP_DAILY_CONTAINER_GIB_S_LIMIT"
  | "CLIP_MONTHLY_CONTAINER_GIB_S_LIMIT"
  | "CLIP_DAILY_R2_PUT_LIMIT"
  | "CLIP_MAX_RAW_BYTES"
  | "CLIP_MAX_EVENTS_BYTES"
>;

const SYSTEM_MODULE_RE = /^(?:ntdll|kernel32|kernelbase|ucrtbase|msvcrt|vcruntime\d+|user32|gdi32|win32u|rpcrt4|combase|ole32|advapi32|sechost|libsystem_|libdyld|libc\.so|libpthread|libm\.so|ld-linux)/iu;

const MAX_POLL_ATTEMPTS = 3;

type RawSymbolicatorFrame = {
  function?: string;
  symbol?: string;
  filename?: string;
  abs_path?: string;
  lineno?: number;
  colno?: number;
  instruction_addr?: string;
  package?: string;
  status?: string;
  in_app?: boolean;
};

type RawSymbolicatorStacktrace = {
  thread_id?: string | number;
  is_requesting?: boolean;
  registers?: Record<string, string>;
  frames?: RawSymbolicatorFrame[];
};

type RawSymbolicatorModule = {
  type?: string;
  debug_id?: string;
  code_id?: string;
  code_file?: string;
  debug_file?: string;
  image_addr?: string;
  image_size?: number;
  debug_status?: string;
  arch?: string;
};

type RawSymbolicatorResponse = {
  status?: "completed" | "pending" | "failed";
  message?: string;
  request_id?: string;
  crashed?: boolean;
  crash_reason?: string;
  assertion?: string;
  system_info?: {
    os_name?: string;
    os_version?: string;
    cpu_arch?: string;
    device_model?: string;
  };
  stacktraces?: RawSymbolicatorStacktrace[];
  modules?: RawSymbolicatorModule[];
};

const SYMBOLICATOR_TIMEOUT_MS = 35_000;
const MAX_SYMBOLICATOR_THREADS = 64;
const MAX_SYMBOLICATOR_FRAMES = 200;

function canInvokeSymbolicator(env: Pick<ClipEnv, "SYMBOLICATOR" | "SYMBOLICATOR_URL">): boolean {
  return Boolean(env.SYMBOLICATOR_URL?.trim() || env.SYMBOLICATOR);
}

async function fetchSymbolicator(
  env: Pick<ClipEnv, "SYMBOLICATOR" | "SYMBOLICATOR_URL">,
  path: string,
  init: RequestInit,
): Promise<Response | null> {
  const withTimeout: RequestInit = {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(SYMBOLICATOR_TIMEOUT_MS),
  };
  const overrideUrl = env.SYMBOLICATOR_URL?.trim();
  if (overrideUrl) {
    const base = overrideUrl.replace(/\/+$/u, "");
    return fetch(`${base}${path}`, withTimeout);
  }
  if (env.SYMBOLICATOR) {
    const stub = env.SYMBOLICATOR.get(env.SYMBOLICATOR.idFromName("default"));
    return stub.fetch(new Request(`http://symbolicator${path}`, withTimeout));
  }
  return null;
}

const MAX_SYMBOLICATOR_ERROR_READ_BYTES = 4096;

function sanitizeSymbolicatorLogText(raw: string): string {
  return scrubPiiText(raw)
    .replace(/("?X-Clip-Symbol-Token"?\s*[:=]\s*"?)[^\s,;"}]+/giu, "$1[REDACTED]")
    .replace(/\b\d{9,12}\.[a-f0-9]{64}\b/giu, "[REDACTED]")
    .replace(/[\r\n\u0000]+/gu, " ")
    .trim()
    .slice(0, 300);
}

async function readSymbolicatorErrorExcerpt(res: Response): Promise<string> {
  try {
    let raw = "";
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (total < MAX_SYMBOLICATOR_ERROR_READ_BYTES) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          const remaining = MAX_SYMBOLICATOR_ERROR_READ_BYTES - total;
          chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
          total += Math.min(value.byteLength, remaining);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      raw = new TextDecoder("utf-8", { fatal: false }).decode(merged);
    } else {
      raw = await res.text();
    }
    return sanitizeSymbolicatorLogText(raw);
  } catch {
    return "";
  }
}

export async function buildSymbolicatorSources(
  env: Pick<ClipEnv, "APP_ORIGIN" | "TOKEN_ENCRYPTION_KEY">,
  projectId: string,
  usePublicSymbols: boolean,
) {
  const token = await issueSymbolProxyToken(env, projectId);
  const origin = env.APP_ORIGIN.replace(/\/+$/u, "");
  const sources: Array<Record<string, unknown>> = [
    {
      id: "clip-project",
      type: "http",
      url: `${origin}/internal/symbols/${encodeURIComponent(projectId)}/`,
      headers: { "X-Clip-Symbol-Token": token },
      layout: { type: "unified" },
    },
  ];
  if (usePublicSymbols) {
    sources.push({
      id: "microsoft",
      type: "http",
      url: "https://msdl.microsoft.com/download/symbols/",
      layout: { type: "symstore" },
      filters: { filetypes: ["pdb", "pe"] },
    });
  }
  return sources;
}

async function pollIfPending(
  env: Pick<ClipEnv, "SYMBOLICATOR" | "SYMBOLICATOR_URL">,
  initial: RawSymbolicatorResponse,
): Promise<RawSymbolicatorResponse> {
  let current = initial;
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
    if (current.status !== "pending" || !current.request_id) break;
    const pollRes = await fetchSymbolicator(
      env,
      `/requests/${encodeURIComponent(current.request_id)}?timeout=30`,
      { method: "GET" },
    );
    if (!pollRes || !pollRes.ok) break;
    current = (await pollRes.json()) as RawSymbolicatorResponse;
  }
  return current;
}

async function loadProjectIl2CppMap(
  env: Pick<ClipEnv, "DB" | "CLIP_SYMBOLS">,
  projectId: string,
  release: string,
): Promise<ParsedIl2CppLineMap | null> {
  if (!env.CLIP_SYMBOLS) return null;
  let row: { r2_key: string } | null = null;
  if (release) {
    row = await env.DB.prepare(
      `SELECT r2_key FROM debug_files
       WHERE project_id = ? AND file_type = 'il2cpp_map' AND release = ?
       ORDER BY uploaded_at DESC LIMIT 1`,
    ).bind(projectId, release).first<{ r2_key: string }>();
  }
  if (!row) {
    row = await env.DB.prepare(
      `SELECT r2_key FROM debug_files
       WHERE project_id = ? AND file_type = 'il2cpp_map'
       ORDER BY uploaded_at DESC LIMIT 1`,
    ).bind(projectId).first<{ r2_key: string }>();
  }
  if (!row) return null;
  const obj = await env.CLIP_SYMBOLS.get(row.r2_key);
  if (!obj) return null;
  try {
    return parseIl2CppLineMap(await obj.text());
  } catch {
    return null;
  }
}

function cleanSingle(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return scrubPiiText(value).replace(/[\r\n\u0000]+/gu, " ").trim().slice(0, maxLen);
}

function mapSymbolicatorFrame(frame: RawSymbolicatorFrame, engine: EngineId): StackFrame {
  const instructionAddr = cleanSingle(frame.instruction_addr ?? "", 64);
  const rawFile = cleanSingle(frame.filename ?? frame.abs_path ?? frame.package ?? "", 500);
  const file = rawFile ? normalizeFrameFilePath(rawFile) : (instructionAddr || "<unknown>");
  const fn = cleanSingle(frame.function ?? frame.symbol ?? "", 300) || instructionAddr || "<unknown>";
  const line = typeof frame.lineno === "number" && Number.isFinite(frame.lineno) && frame.lineno > 0
    ? Math.trunc(frame.lineno)
    : null;
  const col = typeof frame.colno === "number" && Number.isFinite(frame.colno) && frame.colno > 0
    ? Math.trunc(frame.colno)
    : null;
  const pkg = cleanSingle(frame.package ?? "", 200);
  const inApp = typeof frame.in_app === "boolean"
    ? frame.in_app
    : isInAppFrameForEngine(engine, file, fn, pkg);
  const loc = line !== null ? `${file}:${line}${col !== null ? `:${col}` : ""}` : file;
  return {
    fn,
    file,
    line,
    col,
    raw: `at ${fn} (${loc})`,
    inApp,
    ...(instructionAddr ? { instructionAddr } : {}),
  };
}

function isFrameSymbolized(frame: RawSymbolicatorFrame): boolean {
  if (frame.status === "symbolicated") return true;
  const fn = (frame.function ?? frame.symbol ?? "").trim();
  const file = (frame.filename ?? frame.abs_path ?? "").trim();
  return Boolean((fn && fn !== "<unknown>" && !fn.startsWith("0x")) || file);
}

function extractBasename(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  return normalized.split("/").pop() ?? normalized;
}

function sanitizeRegisters(raw: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 48) break;
    const key = k.replace(/[^A-Za-z0-9_.-]/gu, "").slice(0, 24);
    const val = typeof v === "string" ? v.replace(/[\r\n\u0000]/gu, "").slice(0, 64) : "";
    if (key && val) {
      out[key] = val;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function sanitizeModules(rawModules: readonly RawSymbolicatorModule[] | undefined): SymbolicatedModuleRecord[] {
  if (!Array.isArray(rawModules)) return [];
  return rawModules.slice(0, 250).map((mod) => ({
    ...(typeof mod.type === "string" ? { type: cleanSingle(mod.type, 32) } : {}),
    ...(typeof mod.debug_id === "string" ? { debugId: cleanSingle(mod.debug_id, 128) } : {}),
    ...(typeof mod.code_id === "string" ? { codeId: cleanSingle(mod.code_id, 128) } : {}),
    ...(typeof mod.code_file === "string" ? { codeFile: cleanSingle(mod.code_file, 300) } : {}),
    ...(typeof mod.debug_file === "string" ? { debugFile: cleanSingle(mod.debug_file, 300) } : {}),
    ...(typeof mod.image_addr === "string" ? { imageAddr: cleanSingle(mod.image_addr, 32) } : {}),
    ...(typeof mod.image_size === "number" && Number.isFinite(mod.image_size) ? { imageSize: Math.trunc(mod.image_size) } : {}),
    ...(typeof mod.debug_status === "string" ? { debugStatus: cleanSingle(mod.debug_status, 32) } : {}),
    ...(typeof mod.arch === "string" ? { arch: cleanSingle(mod.arch, 32) } : {}),
  }));
}

export type SymbolicateTarget = {
  issueId: string;
  eventId: string;
  engine: EngineId;
  errorName: string;
  message: string;
  gameVersion: string;
  context: EngineContext;
  hasMinidump: boolean;
  r2MinidumpKey: string | null;
  r2EventKey: string | null;
  minidumpBytes?: Uint8Array | null;
  existingFullEvent?: FullEventPayload | null;
};

export type SymbolicationOutcome = {
  attempted: boolean;
  resolvedIssueId: string;
  mergedIntoExisting: boolean;
  mergedTargetAiDone?: boolean;
  mergedTargetPrevOccurrences?: number;
  symbolicationStatus: SymbolicationStatus;
  missingDebugIds: string[];
  frames: StackFrame[];
  crashCategory: CrashCategory;
  engine: EngineId;
  errorName: string;
  message: string;
  culprit: string;
  il2cppMappedCount: number;
  minidumpPurged: boolean;
};

class TransientSymbolicatorError extends Error {}

function isUniqueConstraintError(err: unknown): boolean {
  const parts: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (current instanceof Error) {
      if (current.message) parts.push(current.message);
      current = (current as { cause?: unknown }).cause;
    } else if (typeof current === "object" && "message" in current) {
      parts.push(String((current as { message?: unknown }).message ?? ""));
      current = (current as { cause?: unknown }).cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE/iu.test(parts.join(" "));
}

function collectOverflowR2Entries(
  rows: readonly {
    r2_event_key: string | null;
    r2_minidump_key: string | null;
    r2_event_bytes?: number | null;
    r2_minidump_bytes?: number | null;
    attachments_json: string | null;
  }[],
): Array<{ bucket: BudgetR2Bucket; r2Key: string; sizeBytes?: number }> {
  const entries: Array<{ bucket: BudgetR2Bucket; r2Key: string; sizeBytes?: number }> = [];
  for (const row of rows) {
    if (row.r2_event_key) {
      entries.push({ bucket: "events", r2Key: row.r2_event_key, sizeBytes: Math.max(0, Number(row.r2_event_bytes ?? 0)) });
    }
    if (row.r2_minidump_key) {
      entries.push({ bucket: "ingest_raw", r2Key: row.r2_minidump_key, sizeBytes: Math.max(0, Number(row.r2_minidump_bytes ?? 0)) });
    }
    if (row.attachments_json) {
      try {
        const atts = JSON.parse(row.attachments_json) as EventAttachmentMeta[];
        for (const att of atts) {
          if (att?.r2Key) {
            entries.push({ bucket: "events", r2Key: att.r2Key, sizeBytes: typeof att.sizeBytes === "number" ? att.sizeBytes : 0 });
          }
        }
      } catch {
      }
    }
  }
  return entries;
}

export async function symbolicateEventWithContainer(
  env: SymbolicatorEnv,
  scope: SymbolicatorScope,
  target: SymbolicateTarget,
): Promise<SymbolicationOutcome> {
  const settings = await env.DB.prepare(
    "SELECT retain_raw_minidump, use_public_symbols FROM project_settings WHERE project_id = ?",
  ).bind(scope.projectId).first<{ retain_raw_minidump: number | null; use_public_symbols: number | null }>();
  const retainRawMinidump = (settings?.retain_raw_minidump ?? 0) === 1;
  const usePublicSymbols = (settings?.use_public_symbols ?? 1) === 1;

  let currentR2MinidumpKey = target.r2MinidumpKey;
  let minidumpBytes = target.minidumpBytes ?? null;

  const purgeMinidumpIfNeeded = async (): Promise<boolean> => {
    if (retainRawMinidump) return false;
    if (!currentR2MinidumpKey) return Boolean(target.hasMinidump);
    try {
      const evRow = await env.DB.prepare(
        "SELECT r2_minidump_bytes FROM error_events WHERE id = ?",
      ).bind(target.eventId).first<{ r2_minidump_bytes: number | null }>();
      let minidumpSizeBytes = Math.max(0, Number(evRow?.r2_minidump_bytes ?? 0));
      if (env.CLIP_INGEST_RAW) {
        if (minidumpSizeBytes === 0 && typeof env.CLIP_INGEST_RAW.head === "function") {
          const head = await env.CLIP_INGEST_RAW.head(currentR2MinidumpKey).catch(() => null);
          if (head && typeof head.size === "number") minidumpSizeBytes = head.size;
        }
        await env.CLIP_INGEST_RAW.delete(currentR2MinidumpKey);
      }
      await env.DB.prepare("UPDATE error_events SET r2_minidump_key = NULL, r2_minidump_bytes = 0 WHERE id = ?")
        .bind(target.eventId)
        .run();
      currentR2MinidumpKey = null;
      if (minidumpSizeBytes > 0) {
        await releaseR2Bytes(env.DB, "ingest_raw", minidumpSizeBytes).catch(() => undefined);
      }
      return true;
    } catch {
      return false;
    }
  };

  const stageMinidumpForRetry = async (): Promise<void> => {
    if (!target.hasMinidump || currentR2MinidumpKey || !minidumpBytes || minidumpBytes.byteLength === 0 || !env.CLIP_INGEST_RAW) {
      return;
    }
    const r2PutLimit = parsePositiveIntEnv(env.CLIP_DAILY_R2_PUT_LIMIT, DEFAULT_DAILY_R2_PUT_LIMIT);
    const maxRawBytes = parsePositiveIntEnv(env.CLIP_MAX_RAW_BYTES, DEFAULT_MAX_RAW_BYTES);
    const putAllowed = await acquireIsolateLease(env.DB, {
      metric: "r2_puts",
      limit: r2PutLimit,
      blockSize: 100,
    });
    if (!putAllowed) return;
    const reservedRaw = await reserveR2Bytes(env.DB, "ingest_raw", minidumpBytes.byteLength, maxRawBytes);
    if (!reservedRaw) return;
    const stageKey = `minidumps/${scope.projectId}/${target.eventId}.dmp`;
    let putDone = false;
    try {
      await env.CLIP_INGEST_RAW.put(stageKey, minidumpBytes, {
        httpMetadata: { contentType: "application/octet-stream" },
        customMetadata: { projectId: scope.projectId, eventId: target.eventId, staged: "1" },
      });
      putDone = true;
      await env.DB.prepare(
        "UPDATE error_events SET r2_minidump_key = ?, r2_minidump_bytes = ? WHERE id = ?",
      ).bind(stageKey, minidumpBytes.byteLength, target.eventId).run();
      currentR2MinidumpKey = stageKey;
    } catch {
      if (putDone) {
        await env.CLIP_INGEST_RAW.delete(stageKey).catch(() => undefined);
      }
      await releaseR2Bytes(env.DB, "ingest_raw", minidumpBytes.byteLength).catch(() => undefined);
    }
  };

  if (!canInvokeSymbolicator(env)) {
    const purged = await purgeMinidumpIfNeeded();
    return {
      attempted: false,
      resolvedIssueId: target.issueId,
      mergedIntoExisting: false,
      symbolicationStatus: "pending",
      missingDebugIds: [],
      frames: [],
      crashCategory: target.hasMinidump ? "native_crash" : "managed_error",
      engine: target.engine,
      errorName: target.errorName,
      message: target.message,
      culprit: "",
      il2cppMappedCount: 0,
      minidumpPurged: purged,
    };
  }

  const budgetAllowed = await reserveContainerBudget(env, scope.projectId, 60);
  if (!budgetAllowed) {
    await stageMinidumpForRetry();
    return {
      attempted: false,
      resolvedIssueId: target.issueId,
      mergedIntoExisting: false,
      symbolicationStatus: "pending",
      missingDebugIds: [],
      frames: [],
      crashCategory: target.hasMinidump ? "native_crash" : "managed_error",
      engine: target.engine,
      errorName: target.errorName,
      message: target.message,
      culprit: "",
      il2cppMappedCount: 0,
      minidumpPurged: false,
    };
  }

  if (!minidumpBytes && currentR2MinidumpKey && env.CLIP_INGEST_RAW) {
    const obj = await env.CLIP_INGEST_RAW.get(currentR2MinidumpKey);
    if (obj) {
      minidumpBytes = new Uint8Array(await obj.arrayBuffer());
    }
  }

  let outcome: SymbolicationOutcome | null = null;
  let shouldPurgeAfter = false;
  try {
    const sources = await buildSymbolicatorSources(env, scope.projectId, usePublicSymbols);
    let rawResponse: RawSymbolicatorResponse | null = null;
    const usedMinidump = Boolean(minidumpBytes && minidumpBytes.byteLength > 0);

    if (usedMinidump && minidumpBytes) {
      const form = new FormData();
      form.append(
        "upload_file_minidump",
        new Blob([minidumpBytes as BlobPart], { type: "application/octet-stream" }),
        "crash.dmp",
      );
      form.append("sources", JSON.stringify(sources));
      form.append("options", JSON.stringify({ dif_candidates: false }));
      let res: Response | null;
      try {
        res = await fetchSymbolicator(
          env,
          `/minidump?timeout=30&scope=${encodeURIComponent(scope.projectId)}`,
          { method: "POST", body: form },
        );
      } catch (fetchErr) {
        throw new TransientSymbolicatorError(fetchErr instanceof Error ? fetchErr.message : String(fetchErr));
      }
      if (!res || res.status >= 500 || res.status === 429) {
        throw new TransientSymbolicatorError(`Symbolicator /minidump unavailable (${res?.status ?? "no-response"})`);
      }
      if (!res.ok) {
        const excerpt = await readSymbolicatorErrorExcerpt(res);
        throw new Error(excerpt ? `Symbolicator /minidump failed (${res.status}): ${excerpt}` : `Symbolicator /minidump failed (${res.status})`);
      }
      rawResponse = await pollIfPending(env, (await res.json()) as RawSymbolicatorResponse);
    } else {
      const existingFull = target.existingFullEvent ?? await loadFullEvent(env.CLIP_EVENTS, target.r2EventKey);
      const rawImages = existingFull?.debugMeta?.images ?? existingFull?.modules?.map((m) => ({
        type: m.type ?? "pe",
        debug_id: m.debugId,
        code_id: m.codeId,
        code_file: m.codeFile,
        debug_file: m.debugFile,
        image_addr: m.imageAddr,
        image_size: m.imageSize,
        arch: m.arch,
      })) ?? [];

      const stacktraces = (existingFull?.threads && existingFull.threads.length > 0
        ? existingFull.threads.slice(0, MAX_SYMBOLICATOR_THREADS)
        : []).map((t) => ({
        registers: t.registers ?? {},
        // Convert Clip's top-first frames to Sentry/Symbolicator caller_first (oldest-first) order
        frames: [...t.frames]
          .slice(0, MAX_SYMBOLICATOR_FRAMES)
          .reverse()
          .map((f) => {
            const addr = f.instructionAddr
              ?? (/^0x[0-9a-f]+$/iu.test(f.fn) ? f.fn : /^0x[0-9a-f]+$/iu.test(f.file) ? f.file : undefined);
            if (!addr) return null;
            return {
              instruction_addr: addr,
              filename: f.file,
              function: f.fn,
              lineno: f.line ?? undefined,
              colno: f.col ?? undefined,
            };
          })
          .filter((frame): frame is NonNullable<typeof frame> => frame !== null),
      })).filter((st) => st.frames.length > 0);

      let res: Response | null;
      try {
        res = await fetchSymbolicator(
          env,
          `/symbolicate?timeout=30&scope=${encodeURIComponent(scope.projectId)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              sources,
              modules: rawImages,
              stacktraces,
              options: { dif_candidates: false },
            }),
          },
        );
      } catch (fetchErr) {
        throw new TransientSymbolicatorError(fetchErr instanceof Error ? fetchErr.message : String(fetchErr));
      }
      if (!res || res.status >= 500 || res.status === 429) {
        throw new TransientSymbolicatorError(`Symbolicator /symbolicate unavailable (${res?.status ?? "no-response"})`);
      }
      if (!res.ok) {
        const excerpt = await readSymbolicatorErrorExcerpt(res);
        throw new Error(excerpt ? `Symbolicator /symbolicate failed (${res.status}): ${excerpt}` : `Symbolicator /symbolicate failed (${res.status})`);
      }
      rawResponse = await pollIfPending(env, (await res.json()) as RawSymbolicatorResponse);
    }

    if (rawResponse?.status === "pending") {
      throw new TransientSymbolicatorError("Symbolicator request remained pending");
    }

    if (!rawResponse || rawResponse.status === "failed") {
      console.error(JSON.stringify({
        event: "clip_symbolicator_error",
        projectId: scope.projectId,
        issueId: target.issueId,
        eventId: target.eventId,
        status: rawResponse?.status ?? "empty",
        error: typeof rawResponse?.message === "string"
          ? sanitizeSymbolicatorLogText(rawResponse.message)
          : "Symbolicator returned failed response",
      }));
      shouldPurgeAfter = true;
      await markSymbolicationFailed(env.DB, target.issueId, target.eventId);
      outcome = {
        attempted: true,
        resolvedIssueId: target.issueId,
        mergedIntoExisting: false,
        symbolicationStatus: "failed",
        missingDebugIds: [],
        frames: [],
        crashCategory: target.hasMinidump ? "native_crash" : "managed_error",
        engine: target.engine,
        errorName: target.errorName,
        message: target.message,
        culprit: "",
        il2cppMappedCount: 0,
        minidumpPurged: false,
      };
    } else {
      shouldPurgeAfter = true;
      const il2cppMap = await loadProjectIl2CppMap(env, scope.projectId, target.gameVersion);

      const rawStacktraces = (Array.isArray(rawResponse.stacktraces) ? rawResponse.stacktraces : [])
        .slice(0, MAX_SYMBOLICATOR_THREADS);
      const threads: EventThreadRecord[] = [];
      let primaryFrames: StackFrame[] = [];
      let resolvedFrameCount = 0;
      let resolvedAppFrameCount = 0;
      let il2cppMappedCount = 0;

      for (let idx = 0; idx < rawStacktraces.length; idx += 1) {
        const st = rawStacktraces[idx]!;
        const stFrames = Array.isArray(st.frames) ? st.frames : [];
        // Symbolicator /minidump returns FrameOrder::CalleeFirst (crash site at frames[0]).
        // /symbolicate receives our reversed caller-first payload and returns caller-first frames.
        const orderedRawFrames = usedMinidump
          ? stFrames.slice(0, MAX_SYMBOLICATOR_FRAMES)
          : [...stFrames.slice(-MAX_SYMBOLICATOR_FRAMES)].reverse();
        const mapped = orderedRawFrames.map((f) => {
          if (isFrameSymbolized(f)) resolvedFrameCount += 1;
          return mapSymbolicatorFrame(f, target.engine);
        });
        let finalFrames = mapped;
        if (il2cppMap && finalFrames.length > 0) {
          const reversed = applyIl2CppReverseMapping(finalFrames, il2cppMap);
          finalFrames = reversed.frames;
          il2cppMappedCount += reversed.mappedCount;
        }
        const isCrashed = Boolean(st.is_requesting) || (idx === 0 && rawStacktraces.every((s) => !s.is_requesting));
        if (isCrashed) {
          primaryFrames = finalFrames;
          resolvedAppFrameCount = finalFrames.filter((f) => f.inApp && !/^0x[0-9a-f]+$/iu.test(f.fn)).length;
        }
        const safeThreadId = typeof st.thread_id === "number" && Number.isFinite(st.thread_id)
          ? Math.trunc(st.thread_id)
          : typeof st.thread_id === "string" && st.thread_id.trim()
            ? cleanSingle(st.thread_id, 64)
            : idx;
        threads.push({
          id: safeThreadId,
          name: isCrashed ? "crashed-thread" : `thread-${safeThreadId}`,
          crashed: isCrashed,
          current: isCrashed,
          registers: sanitizeRegisters(st.registers),
          frames: finalFrames,
        });
      }

      const modules = sanitizeModules(rawResponse.modules);
      const missingAppDebugIds = new Set<string>();
      const missingAnyDebugIds = new Set<string>();
      for (const mod of modules) {
        if (mod.debugStatus === "missing" && mod.debugId) {
          missingAnyDebugIds.add(mod.debugId);
          const modName = extractBasename(mod.codeFile || mod.debugFile || "");
          if (!SYSTEM_MODULE_RE.test(modName)) {
            missingAppDebugIds.add(mod.debugId);
          }
        }
      }

      const missingDebugIds = missingAppDebugIds.size > 0
        ? [...missingAppDebugIds]
        : (resolvedFrameCount === 0 ? [...missingAnyDebugIds] : []);

      let symbolicationStatus: SymbolicationStatus;
      if (missingDebugIds.length > 0 && resolvedAppFrameCount === 0) {
        symbolicationStatus = "missing_symbols";
      } else if (resolvedFrameCount > 0 || il2cppMappedCount > 0) {
        symbolicationStatus = "symbolized";
      } else if (missingAnyDebugIds.size > 0) {
        symbolicationStatus = "missing_symbols";
      } else {
        symbolicationStatus = "symbolized";
      }

      const sys = rawResponse.system_info;
      const systemInfo: SymbolicatedSystemInfo | undefined = sys
        ? {
            ...(sys.os_name ? { osName: cleanSingle(sys.os_name, 100) } : {}),
            ...(sys.os_version ? { osVersion: cleanSingle(sys.os_version, 100) } : {}),
            ...(sys.cpu_arch ? { cpuArch: cleanSingle(sys.cpu_arch, 32) } : {}),
            ...(sys.device_model ? { deviceModel: cleanSingle(sys.device_model, 100) } : {}),
          }
        : undefined;

      const effectiveEngine: EngineId = il2cppMappedCount > 0 && target.engine === "custom" ? "unity" : target.engine;
      const crashReason = cleanSingle(rawResponse.crash_reason || rawResponse.assertion || "", 200);
      const refinedErrorName = crashReason && target.errorName === "NativeCrash" ? crashReason : target.errorName;
      const hasPlaceholderMessage =
        target.message.includes("pending symbolication")
        || (target.hasMinidump && (target.message === "NativeCrash" || target.message === target.errorName));
      const refinedMessage = crashReason && hasPlaceholderMessage
        ? `${crashReason}${primaryFrames[0]?.fn ? ` in ${primaryFrames[0].fn}` : ""}`
        : target.message;

      const crashCategory = classifyCrashCategory({
        engine: effectiveEngine,
        errorName: refinedErrorName,
        message: refinedMessage,
        frames: primaryFrames,
        hasMinidump: target.hasMinidump,
        mechanismType: target.hasMinidump ? "minidump" : undefined,
      });

      const stack = primaryFrames.length > 0
        ? `${refinedErrorName}: ${refinedMessage}\n${primaryFrames.map((f) => `    ${f.raw}`).join("\n")}`.slice(0, 16000)
        : "";
      const culprit = buildCulprit(effectiveEngine, primaryFrames, target.context);
      const title = buildIssueTitle(refinedErrorName, refinedMessage);
      const plain = buildPlainIssuePresentation({
        engine: effectiveEngine,
        errorName: refinedErrorName,
        message: refinedMessage,
        context: target.context,
        frames: primaryFrames,
      });
      const newFingerprint = await sha256Hex(buildFingerprintInputV3({
        engine: effectiveEngine,
        errorName: refinedErrorName,
        message: refinedMessage,
        frames: primaryFrames,
        context: target.context,
        crashCategory,
      }));

      let r2EventKey = target.r2EventKey;
      let nextR2EventBytes: number | null = null;
      if (env.CLIP_EVENTS) {
        const existingFull = target.existingFullEvent ?? await loadFullEvent(env.CLIP_EVENTS, r2EventKey);
        const prevEventRow = await env.DB.prepare(
          "SELECT r2_event_bytes FROM error_events WHERE id = ?",
        ).bind(target.eventId).first<{ r2_event_bytes: number | null }>();
        const prevEventBytes = Math.max(0, Number(prevEventRow?.r2_event_bytes ?? 0));
        const candidateKey = r2EventKey || `events/${scope.projectId}/${target.eventId}.json`;
        const updatedFull: FullEventPayload = {
          ...existingFull,
          threads,
          modules,
          ...(systemInfo ? { systemInfo } : {}),
        };
        const serializedFull = JSON.stringify(updatedFull);
        const nextBytes = new TextEncoder().encode(serializedFull).byteLength;
        const deltaBytes = nextBytes - prevEventBytes;
        const maxEventsBytes = parsePositiveIntEnv(env.CLIP_MAX_EVENTS_BYTES, DEFAULT_MAX_EVENTS_BYTES);
        let canWriteFull = true;
        if (deltaBytes > 0) {
          canWriteFull = await reserveR2Bytes(env.DB, "events", deltaBytes, maxEventsBytes);
        }
        if (canWriteFull) {
          try {
            await env.CLIP_EVENTS.put(candidateKey, serializedFull, {
              httpMetadata: { contentType: "application/json; charset=utf-8" },
              customMetadata: { projectId: scope.projectId, eventId: target.eventId },
            });
            r2EventKey = candidateKey;
            nextR2EventBytes = nextBytes;
            if (deltaBytes < 0) {
              await releaseR2Bytes(env.DB, "events", -deltaBytes).catch(() => undefined);
            }
          } catch (err) {
            if (deltaBytes > 0) {
              await releaseR2Bytes(env.DB, "events", deltaBytes).catch(() => undefined);
            }
            throw err;
          }
        }
      }

      const framesJson = JSON.stringify(primaryFrames);
      const missingJson = JSON.stringify(missingDebugIds);
      const updatedAt = now();

      type FpOwnerRow = {
        id: string;
        status: IssueStatus;
        resolved_at: number | null;
        resolved_in_release: string | null;
        latest_version: string;
        first_version: string;
        last_seen_at: number;
        first_seen_at: number;
        ai_summary_source: string | null;
        occurrence_count: number;
      };
      const findFingerprintOwner = (): Promise<FpOwnerRow | null> =>
        env.DB.prepare(
          `SELECT id, status, resolved_at, resolved_in_release, latest_version, first_version,
                  last_seen_at, first_seen_at, ai_summary_source, occurrence_count
           FROM error_issues
           WHERE project_id = ? AND fingerprint = ? AND id <> ?`,
        ).bind(scope.projectId, newFingerprint, target.issueId).first<FpOwnerRow>();

      let resolvedIssueId = target.issueId;
      let mergedIntoExisting = false;
      let mergedTargetAiDone = false;
      let mergedTargetPrevOccurrences: number | undefined;

      const mergeIntoOwner = async (owner: FpOwnerRow): Promise<void> => {
        resolvedIssueId = owner.id;
        mergedIntoExisting = true;
        mergedTargetAiDone = owner.ai_summary_source === "ai";
        mergedTargetPrevOccurrences = Number(owner.occurrence_count ?? 0);

        const [targetEventRow, targetIssueRow, eventCountRow] = await Promise.all([
          env.DB.prepare(
            `SELECT occurrences, occurred_at, game_version, reporter_hash, os_name, os_version, platform, gpu_name
             FROM error_events WHERE id = ?`,
          ).bind(target.eventId).first<{
            occurrences: number;
            occurred_at: number;
            game_version: string;
            reporter_hash: string;
            os_name: string;
            os_version: string;
            platform: string;
            gpu_name: string;
          }>(),
          env.DB.prepare(
            "SELECT occurrence_count, event_count, first_seen_at, last_seen_at, first_version, latest_version FROM error_issues WHERE id = ?",
          ).bind(target.issueId).first<{
            occurrence_count: number;
            event_count: number;
            first_seen_at: number;
            last_seen_at: number;
            first_version: string;
            latest_version: string;
          }>(),
          env.DB.prepare(
            "SELECT COUNT(*) AS cnt FROM error_events WHERE issue_id = ?",
          ).bind(target.issueId).first<{ cnt: number }>(),
        ]);

        const isWholeIssueMerge = Number(eventCountRow?.cnt ?? 1) <= 1;
        const eventOccurrences = Math.max(1, Number(targetEventRow?.occurrences ?? 1));
        const addOccurrences = isWholeIssueMerge
          ? Math.max(eventOccurrences, Number(targetIssueRow?.occurrence_count ?? eventOccurrences))
          : eventOccurrences;
        const addEvents = isWholeIssueMerge ? Math.max(1, Number(targetIssueRow?.event_count ?? 1)) : 1;
        const movedOccurredAt = Number(targetEventRow?.occurred_at ?? updatedAt);
        const movedFirstSeen = isWholeIssueMerge
          ? Math.min(movedOccurredAt, Number(targetIssueRow?.first_seen_at ?? movedOccurredAt))
          : movedOccurredAt;
        const movedLastSeen = isWholeIssueMerge
          ? Math.max(movedOccurredAt, Number(targetIssueRow?.last_seen_at ?? movedOccurredAt))
          : movedOccurredAt;
        const movedLatestVersion = (isWholeIssueMerge ? targetIssueRow?.latest_version : targetEventRow?.game_version)
          || target.gameVersion
          || "";
        const movedFirstVersion = (isWholeIssueMerge ? targetIssueRow?.first_version : targetEventRow?.game_version)
          || target.gameVersion
          || "";

        let newReportersDelta = 0;
        const mergeBucketStmts: D1PreparedStatement[] = [];
        const oldOsFacetValue = normalizeOsFacetValue(
          targetEventRow?.os_name,
          targetEventRow?.os_version,
          targetEventRow?.platform,
        );
        const newOsFacetValue = systemInfo?.osName
          ? normalizeOsFacetValue(systemInfo.osName, systemInfo.osVersion, systemInfo.osName)
          : oldOsFacetValue;
        const evGameVersion = targetEventRow?.game_version || target.gameVersion || "";

        if (isWholeIssueMerge) {
          const reporterMergeRes = await env.DB.prepare(
            `INSERT OR IGNORE INTO error_issue_reporters (issue_id, reporter_hash, first_seen_at, last_seen_at)
             SELECT ?, reporter_hash, first_seen_at, last_seen_at
             FROM error_issue_reporters
             WHERE issue_id = ?`,
          ).bind(owner.id, target.issueId).run();
          newReportersDelta = Math.max(0, Number(reporterMergeRes.meta.changes ?? 0));

          const [targetBucketsRes, targetFacetsRes] = await Promise.all([
            env.DB.prepare(
              `SELECT bucket_hour, occurrence_count, sampled_dropped_count
               FROM issue_hourly_buckets WHERE issue_id = ?`,
            ).bind(target.issueId).all<{
              bucket_hour: number;
              occurrence_count: number;
              sampled_dropped_count: number;
            }>(),
            env.DB.prepare(
              `SELECT facet_type, facet_value, occurrence_count, last_seen_at
               FROM issue_facets WHERE issue_id = ?`,
            ).bind(target.issueId).all<IssueFacetRow>(),
          ]);
          for (const bucket of targetBucketsRes.results) {
            mergeBucketStmts.push(
              env.DB.prepare(
                `INSERT INTO issue_hourly_buckets (project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
                   occurrence_count = issue_hourly_buckets.occurrence_count + excluded.occurrence_count,
                   sampled_dropped_count = issue_hourly_buckets.sampled_dropped_count + excluded.sampled_dropped_count`,
              ).bind(
                scope.projectId,
                owner.id,
                bucket.bucket_hour,
                bucket.occurrence_count,
                bucket.sampled_dropped_count,
              ),
            );
          }
          mergeBucketStmts.push(
            ...buildMergeIssueFacetStatements(env.DB, {
              projectId: scope.projectId,
              sourceIssueId: target.issueId,
              targetIssueId: owner.id,
              sourceFacets: targetFacetsRes.results,
            }),
            ...buildUpgradeOsFacetStatements(env.DB, {
              projectId: scope.projectId,
              issueId: owner.id,
              oldOsValue: oldOsFacetValue,
              newOsValue: newOsFacetValue,
              occurrences: eventOccurrences,
              occurredAt: movedOccurredAt,
            }),
          );
        } else {
          if (targetEventRow?.reporter_hash) {
            const reporterMergeRes = await env.DB.prepare(
              `INSERT OR IGNORE INTO error_issue_reporters (issue_id, reporter_hash, first_seen_at, last_seen_at)
               VALUES (?, ?, ?, ?)`,
            ).bind(owner.id, targetEventRow.reporter_hash, movedOccurredAt, movedOccurredAt).run();
            newReportersDelta = Math.max(0, Number(reporterMergeRes.meta.changes ?? 0));
          }
          const bucketHour = Math.floor(movedOccurredAt / 3_600_000) * 3_600_000;
          const sourceFacets = extractEventFacets({
            osName: targetEventRow?.os_name,
            osVersion: targetEventRow?.os_version,
            platform: targetEventRow?.platform,
            gameVersion: evGameVersion,
            gpuName: targetEventRow?.gpu_name,
          });
          const targetFacets = extractEventFacets({
            osName: systemInfo?.osName || targetEventRow?.os_name,
            osVersion: systemInfo?.osName ? (systemInfo.osVersion ?? "") : targetEventRow?.os_version,
            platform: systemInfo?.osName || targetEventRow?.platform,
            gameVersion: evGameVersion,
            gpuName: targetEventRow?.gpu_name,
          });
          mergeBucketStmts.push(
            env.DB.prepare(
              `INSERT INTO issue_hourly_buckets (project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
               VALUES (?, ?, ?, ?, 0)
               ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
                 occurrence_count = issue_hourly_buckets.occurrence_count + excluded.occurrence_count`,
            ).bind(scope.projectId, owner.id, bucketHour, eventOccurrences),
            env.DB.prepare(
              `UPDATE issue_hourly_buckets
               SET occurrence_count = MAX(0, occurrence_count - ?)
               WHERE issue_id = ? AND bucket_hour = ?`,
            ).bind(eventOccurrences, target.issueId, bucketHour),
            ...buildMoveEventFacetStatements(env.DB, {
              projectId: scope.projectId,
              sourceIssueId: target.issueId,
              targetIssueId: owner.id,
              targetFacets,
              sourceFacets,
              occurrences: eventOccurrences,
              occurredAt: movedOccurredAt,
            }),
          );
        }

        const isResolved = owner.status === "resolved";
        const afterResolve = owner.resolved_at === null || updatedAt >= owner.resolved_at;
        const differentRelease = !owner.resolved_in_release
          || !movedLatestVersion
          || owner.resolved_in_release !== movedLatestVersion;
        const regressed = isResolved && afterResolve && differentRelease;
        const nextStatus: IssueStatus = regressed ? "open" : owner.status;

        const mergeStmts: D1PreparedStatement[] = [
          env.DB.prepare(
            `UPDATE error_events
             SET issue_id = ?, engine = ?, error_name = ?, message = ?, stack = ?, frames_json = ?,
                 crash_category = ?, symbolication_status = ?, r2_event_key = ?,
                 r2_event_bytes = COALESCE(?, r2_event_bytes),
                 os_name = CASE WHEN ? <> '' THEN ? ELSE os_name END,
                 os_version = CASE WHEN ? <> '' THEN ? ELSE os_version END,
                 platform = CASE WHEN ? <> '' THEN ? ELSE platform END
             WHERE id = ?`,
          ).bind(
            owner.id,
            effectiveEngine,
            refinedErrorName,
            refinedMessage,
            stack,
            framesJson,
            crashCategory,
            symbolicationStatus,
            r2EventKey,
            nextR2EventBytes,
            systemInfo?.osName ?? "",
            systemInfo?.osName ?? "",
            systemInfo?.osVersion ?? "",
            systemInfo?.osVersion ?? "",
            systemInfo?.osName ?? "",
            systemInfo?.osName ?? "",
            target.eventId,
          ),
          ...mergeBucketStmts,
          env.DB.prepare(
            `UPDATE error_issues
             SET status = ?,
                 resolved_at = CASE WHEN ? = 'open' THEN NULL ELSE resolved_at END,
                 regressed_at = CASE WHEN ? = 1 THEN ? ELSE regressed_at END,
                 engine = ?,
                 error_name = ?,
                 message = ?,
                 title = ?,
                 plain_title = CASE WHEN ai_summary_source = 'ai' THEN plain_title ELSE ? END,
                 plain_summary = CASE WHEN ai_summary_source = 'ai' THEN plain_summary ELSE ? END,
                 culprit = CASE WHEN ? <> '' THEN ? ELSE culprit END,
                 sample_stack = CASE WHEN ? <> '' THEN ? ELSE sample_stack END,
                 sample_frames_json = CASE WHEN ? <> '[]' THEN ? ELSE sample_frames_json END,
                 occurrence_count = occurrence_count + ?,
                 event_count = event_count + ?,
                 affected_users_count = affected_users_count + ?,
                 first_version = CASE WHEN first_version = '' THEN ? ELSE first_version END,
                 latest_version = CASE
                   WHEN ? <> '' AND ? >= last_seen_at THEN ?
                   WHEN latest_version = '' THEN ?
                   ELSE latest_version
                 END,
                 first_seen_at = MIN(first_seen_at, ?),
                 last_seen_at = MAX(last_seen_at, ?),
                 crash_category = ?,
                 symbolication_status = ?,
                 missing_debug_ids_json = ?,
                 updated_at = ?
             WHERE id = ?`,
          ).bind(
            nextStatus,
            nextStatus,
            regressed ? 1 : 0,
            regressed ? updatedAt : null,
            effectiveEngine,
            refinedErrorName,
            refinedMessage,
            title,
            plain.plainTitle,
            plain.plainSummary,
            culprit,
            culprit,
            stack,
            stack,
            framesJson,
            framesJson,
            addOccurrences,
            addEvents,
            newReportersDelta,
            movedFirstVersion,
            movedLatestVersion,
            movedLastSeen,
            movedLatestVersion,
            movedLatestVersion,
            movedFirstSeen,
            movedLastSeen,
            crashCategory,
            symbolicationStatus,
            missingJson,
            updatedAt,
            owner.id,
          ),
          isWholeIssueMerge
            ? env.DB.prepare(
                "DELETE FROM error_issues WHERE id = ? AND NOT EXISTS (SELECT 1 FROM error_events WHERE issue_id = ?)",
              ).bind(target.issueId, target.issueId)
            : env.DB.prepare(
                `UPDATE error_issues
                 SET occurrence_count = MAX(0, occurrence_count - ?),
                     event_count = MAX(0, event_count - 1),
                     updated_at = ?
                 WHERE id = ?`,
              ).bind(eventOccurrences, updatedAt, target.issueId),
        ];
        for (let i = 0; i < mergeStmts.length; i += 50) {
          await env.DB.batch(mergeStmts.slice(i, i + 50));
        }

        const overflowRows = (await env.DB.prepare(
          `SELECT id, r2_event_key, r2_minidump_key, r2_event_bytes, r2_minidump_bytes, attachments_json
           FROM error_events
           WHERE issue_id = ?
           ORDER BY received_at DESC, id DESC
           LIMIT -1 OFFSET ?`,
        ).bind(owner.id, MAX_EVENTS_PER_ISSUE).all<{
          id: string;
          r2_event_key: string | null;
          r2_minidump_key: string | null;
          r2_event_bytes: number | null;
          r2_minidump_bytes: number | null;
          attachments_json: string | null;
        }>()).results;
        if (overflowRows.length > 0) {
          const sanitizedOverflow = overflowRows.map((row) =>
            row.id === target.eventId && !retainRawMinidump
              ? { ...row, r2_minidump_key: null, r2_minidump_bytes: 0 }
              : row,
          );
          const trimStmts: D1PreparedStatement[] = [
            ...enqueueR2DeletionStatements(env.DB, collectOverflowR2Entries(sanitizedOverflow), updatedAt),
          ];
          for (let i = 0; i < overflowRows.length; i += 50) {
            const slice = overflowRows.slice(i, i + 50);
            const placeholders = slice.map(() => "?").join(", ");
            trimStmts.push(
              env.DB.prepare(`DELETE FROM error_events WHERE id IN (${placeholders})`)
                .bind(...slice.map((row) => row.id)),
            );
          }
          for (let i = 0; i < trimStmts.length; i += 50) {
            await env.DB.batch(trimStmts.slice(i, i + 50));
          }
        }
      };

      const fpOwner = await findFingerprintOwner();
      if (fpOwner) {
        await mergeIntoOwner(fpOwner);
      } else {
        const [targetEventMeta, targetIssueMeta, otherResolvedRow] = await Promise.all([
          env.DB.prepare(
            `SELECT symbolication_status, occurrences, occurred_at, game_version, reporter_hash,
                    engine_context_json, breadcrumbs_json, level, handled, environment,
                    os_name, os_version, platform, gpu_name
             FROM error_events WHERE id = ?`,
          ).bind(target.eventId).first<{
            symbolication_status: SymbolicationStatus;
            occurrences: number;
            occurred_at: number;
            game_version: string;
            reporter_hash: string;
            engine_context_json: string;
            breadcrumbs_json: string;
            level: string;
            handled: number;
            environment: string;
            os_name: string;
            os_version: string;
            platform: string;
            gpu_name: string;
          }>(),
          env.DB.prepare(
            "SELECT fingerprint, environment, level, handled FROM error_issues WHERE id = ?",
          ).bind(target.issueId).first<{
            fingerprint: string;
            environment: string;
            level: string;
            handled: number;
          }>(),
          env.DB.prepare(
            `SELECT COUNT(*) AS cnt FROM error_events
             WHERE issue_id = ? AND id <> ? AND symbolication_status IN ('symbolized', 'missing_symbols')`,
          ).bind(target.issueId, target.eventId).first<{ cnt: number }>(),
        ]);

        const shouldSplitToNewIssue =
          targetEventMeta?.symbolication_status === "pending"
          && Boolean(targetIssueMeta?.fingerprint)
          && targetIssueMeta!.fingerprint !== newFingerprint
          && Number(otherResolvedRow?.cnt ?? 0) > 0;

        let handledSplitOrMerge = false;
        if (shouldSplitToNewIssue) {
          const newIssueId = crypto.randomUUID();
          const eventOccurrences = Math.max(1, Number(targetEventMeta?.occurrences ?? 1));
          const movedOccurredAt = Number(targetEventMeta?.occurred_at ?? updatedAt);
          const movedVersion = targetEventMeta?.game_version || target.gameVersion || "";
          const movedContextJson = targetEventMeta?.engine_context_json || JSON.stringify(target.context);
          const movedBreadcrumbsJson = targetEventMeta?.breadcrumbs_json || "[]";
          const movedLevel = targetEventMeta?.level || targetIssueMeta?.level || "fatal";
          const movedHandled = Number(targetEventMeta?.handled ?? targetIssueMeta?.handled ?? 0);
          const movedEnvironment = targetEventMeta?.environment || targetIssueMeta?.environment || "production";
          const reporterHash = targetEventMeta?.reporter_hash || "";
          const affectedUsersCount = reporterHash ? 1 : 0;
          const bucketHour = Math.floor(movedOccurredAt / 3_600_000) * 3_600_000;

          const inserted = await env.DB.prepare(
            `INSERT OR IGNORE INTO error_issues (
              id, circle_id, project_id, fingerprint, engine, status,
              error_name, message, title, plain_title, plain_summary, ai_explained_at, ai_summary_source, culprit,
              sample_stack, sample_frames_json, sample_context_json, sample_breadcrumbs_json,
              occurrence_count, event_count, affected_users_count,
              first_version, latest_version, first_seen_at, last_seen_at, resolved_at, note,
              grouping_version, crash_category, level, handled, environment,
              resolved_in_release, regressed_at, symbolication_status, missing_debug_ids_json,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, NULL, 'rule', ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, NULL, '', 3, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
          ).bind(
            newIssueId,
            scope.circleId,
            scope.projectId,
            newFingerprint,
            effectiveEngine,
            refinedErrorName,
            refinedMessage,
            title,
            plain.plainTitle,
            plain.plainSummary,
            culprit,
            stack,
            framesJson,
            movedContextJson,
            movedBreadcrumbsJson,
            eventOccurrences,
            affectedUsersCount,
            movedVersion,
            movedVersion,
            movedOccurredAt,
            movedOccurredAt,
            crashCategory,
            movedLevel,
            movedHandled,
            movedEnvironment,
            symbolicationStatus,
            missingJson,
            movedOccurredAt,
            updatedAt,
          ).run();

          if ((inserted.meta.changes ?? 0) === 0) {
            const racedOwner = await findFingerprintOwner();
            if (racedOwner) {
              await mergeIntoOwner(racedOwner);
              handledSplitOrMerge = true;
            }
          } else {
            const splitSourceFacets = extractEventFacets({
              osName: targetEventMeta?.os_name,
              osVersion: targetEventMeta?.os_version,
              platform: targetEventMeta?.platform,
              gameVersion: movedVersion,
              gpuName: targetEventMeta?.gpu_name,
            });
            const splitTargetFacets = extractEventFacets({
              osName: systemInfo?.osName || targetEventMeta?.os_name,
              osVersion: systemInfo?.osName ? (systemInfo.osVersion ?? "") : targetEventMeta?.os_version,
              platform: systemInfo?.osName || targetEventMeta?.platform,
              gameVersion: movedVersion,
              gpuName: targetEventMeta?.gpu_name,
            });
            const splitStmts: D1PreparedStatement[] = [
              env.DB.prepare(
                `UPDATE error_events
                 SET issue_id = ?, engine = ?, error_name = ?, message = ?, stack = ?, frames_json = ?,
                     crash_category = ?, symbolication_status = ?, r2_event_key = ?,
                     r2_event_bytes = COALESCE(?, r2_event_bytes),
                     os_name = CASE WHEN ? <> '' THEN ? ELSE os_name END,
                     os_version = CASE WHEN ? <> '' THEN ? ELSE os_version END,
                     platform = CASE WHEN ? <> '' THEN ? ELSE platform END
                 WHERE id = ?`,
              ).bind(
                newIssueId,
                effectiveEngine,
                refinedErrorName,
                refinedMessage,
                stack,
                framesJson,
                crashCategory,
                symbolicationStatus,
                r2EventKey,
                nextR2EventBytes,
                systemInfo?.osName ?? "",
                systemInfo?.osName ?? "",
                systemInfo?.osVersion ?? "",
                systemInfo?.osVersion ?? "",
                systemInfo?.osName ?? "",
                systemInfo?.osName ?? "",
                target.eventId,
              ),
              ...(reporterHash
                ? [
                    env.DB.prepare(
                      `INSERT OR IGNORE INTO error_issue_reporters (issue_id, reporter_hash, first_seen_at, last_seen_at)
                       VALUES (?, ?, ?, ?)`,
                    ).bind(newIssueId, reporterHash, movedOccurredAt, movedOccurredAt),
                  ]
                : []),
              env.DB.prepare(
                `INSERT INTO issue_hourly_buckets (project_id, issue_id, bucket_hour, occurrence_count, sampled_dropped_count)
                 VALUES (?, ?, ?, ?, 0)
                 ON CONFLICT(issue_id, bucket_hour) DO UPDATE SET
                   occurrence_count = issue_hourly_buckets.occurrence_count + excluded.occurrence_count`,
              ).bind(scope.projectId, newIssueId, bucketHour, eventOccurrences),
              env.DB.prepare(
                `UPDATE issue_hourly_buckets
                 SET occurrence_count = MAX(0, occurrence_count - ?)
                 WHERE issue_id = ? AND bucket_hour = ?`,
              ).bind(eventOccurrences, target.issueId, bucketHour),
              ...buildMoveEventFacetStatements(env.DB, {
                projectId: scope.projectId,
                sourceIssueId: target.issueId,
                targetIssueId: newIssueId,
                targetFacets: splitTargetFacets,
                sourceFacets: splitSourceFacets,
                occurrences: eventOccurrences,
                occurredAt: movedOccurredAt,
              }),
              env.DB.prepare(
                `UPDATE error_issues
                 SET occurrence_count = MAX(0, occurrence_count - ?),
                     event_count = MAX(0, event_count - 1),
                     updated_at = ?
                 WHERE id = ?`,
              ).bind(eventOccurrences, updatedAt, target.issueId),
            ];
            await env.DB.batch(splitStmts);
            resolvedIssueId = newIssueId;
            handledSplitOrMerge = true;
          }
        }

        if (!handledSplitOrMerge) {
          const oldOsValue = normalizeOsFacetValue(
            targetEventMeta?.os_name,
            targetEventMeta?.os_version,
            targetEventMeta?.platform,
          );
          const newOsValue = systemInfo?.osName
            ? normalizeOsFacetValue(systemInfo.osName, systemInfo.osVersion, systemInfo.osName)
            : oldOsValue;
          const upgradeOsStmts = buildUpgradeOsFacetStatements(env.DB, {
            projectId: scope.projectId,
            issueId: target.issueId,
            oldOsValue,
            newOsValue,
            occurrences: Math.max(1, Number(targetEventMeta?.occurrences ?? 1)),
            occurredAt: Number(targetEventMeta?.occurred_at ?? updatedAt),
          });
          try {
            await env.DB.batch([
              env.DB.prepare(
                `UPDATE error_events
                 SET engine = ?, error_name = ?, message = ?, stack = ?, frames_json = ?,
                     crash_category = ?, symbolication_status = ?, r2_event_key = ?,
                     r2_event_bytes = COALESCE(?, r2_event_bytes),
                     os_name = CASE WHEN ? <> '' THEN ? ELSE os_name END,
                     os_version = CASE WHEN ? <> '' THEN ? ELSE os_version END,
                     platform = CASE WHEN ? <> '' THEN ? ELSE platform END
                 WHERE id = ?`,
              ).bind(
                effectiveEngine,
                refinedErrorName,
                refinedMessage,
                stack,
                framesJson,
                crashCategory,
                symbolicationStatus,
                r2EventKey,
                nextR2EventBytes,
                systemInfo?.osName ?? "",
                systemInfo?.osName ?? "",
                systemInfo?.osVersion ?? "",
                systemInfo?.osVersion ?? "",
                systemInfo?.osName ?? "",
                systemInfo?.osName ?? "",
                target.eventId,
              ),
              env.DB.prepare(
                `UPDATE error_issues
                 SET engine = ?,
                     fingerprint = ?,
                     error_name = ?,
                     message = ?,
                     title = ?,
                     plain_title = CASE WHEN ai_summary_source = 'ai' THEN plain_title ELSE ? END,
                     plain_summary = CASE WHEN ai_summary_source = 'ai' THEN plain_summary ELSE ? END,
                     culprit = CASE WHEN ? <> '' THEN ? ELSE culprit END,
                     sample_stack = CASE WHEN ? <> '' THEN ? ELSE sample_stack END,
                     sample_frames_json = CASE WHEN ? <> '[]' THEN ? ELSE sample_frames_json END,
                     crash_category = ?,
                     symbolication_status = ?,
                     missing_debug_ids_json = ?,
                     updated_at = ?
                 WHERE id = ?`,
              ).bind(
                effectiveEngine,
                newFingerprint,
                refinedErrorName,
                refinedMessage,
                title,
                plain.plainTitle,
                plain.plainSummary,
                culprit,
                culprit,
                stack,
                stack,
                framesJson,
                framesJson,
                crashCategory,
                symbolicationStatus,
                missingJson,
                updatedAt,
                target.issueId,
              ),
              ...upgradeOsStmts,
            ]);
          } catch (batchErr) {
            if (!isUniqueConstraintError(batchErr)) {
              throw batchErr;
            }
            const racedOwner = await findFingerprintOwner();
            if (!racedOwner) {
              throw batchErr;
            }
            await mergeIntoOwner(racedOwner);
          }
        }
      }

      outcome = {
        attempted: true,
        resolvedIssueId,
        mergedIntoExisting,
        mergedTargetAiDone,
        ...(mergedTargetPrevOccurrences !== undefined ? { mergedTargetPrevOccurrences } : {}),
        symbolicationStatus,
        missingDebugIds,
        frames: primaryFrames,
        crashCategory,
        engine: effectiveEngine,
        errorName: refinedErrorName,
        message: refinedMessage,
        culprit,
        il2cppMappedCount,
        minidumpPurged: false,
      };
    }
  } catch (err) {
    if (err instanceof TransientSymbolicatorError) {
      console.error(JSON.stringify({
        event: "clip_symbolicator_transient_error",
        projectId: scope.projectId,
        issueId: target.issueId,
        eventId: target.eventId,
        error: sanitizeSymbolicatorLogText(err.message),
      }));
      shouldPurgeAfter = false;
      await stageMinidumpForRetry();
      outcome = {
        attempted: true,
        resolvedIssueId: target.issueId,
        mergedIntoExisting: false,
        symbolicationStatus: "pending",
        missingDebugIds: [],
        frames: [],
        crashCategory: target.hasMinidump ? "native_crash" : "managed_error",
        engine: target.engine,
        errorName: target.errorName,
        message: target.message,
        culprit: "",
        il2cppMappedCount: 0,
        minidumpPurged: false,
      };
    } else {
      console.error(JSON.stringify({
        event: "clip_symbolicator_error",
        projectId: scope.projectId,
        issueId: target.issueId,
        eventId: target.eventId,
        error: sanitizeSymbolicatorLogText(err instanceof Error ? err.message : String(err)),
      }));
      shouldPurgeAfter = true;
      await markSymbolicationFailed(env.DB, target.issueId, target.eventId);
      outcome = {
        attempted: true,
        resolvedIssueId: target.issueId,
        mergedIntoExisting: false,
        symbolicationStatus: "failed",
        missingDebugIds: [],
        frames: [],
        crashCategory: target.hasMinidump ? "native_crash" : "managed_error",
        engine: target.engine,
        errorName: target.errorName,
        message: target.message,
        culprit: "",
        il2cppMappedCount: 0,
        minidumpPurged: false,
      };
    }
  } finally {
    if (shouldPurgeAfter) {
      const purged = await purgeMinidumpIfNeeded();
      if (outcome) {
        outcome.minidumpPurged = purged;
      }
    }
  }
  return outcome!;
}

async function markSymbolicationFailed(db: D1Database, issueId: string, eventId: string): Promise<void> {
  try {
    await db.batch([
      db.prepare("UPDATE error_events SET symbolication_status = 'failed' WHERE id = ?").bind(eventId),
      db.prepare(
        "UPDATE error_issues SET symbolication_status = 'failed', updated_at = ? WHERE id = ? AND symbolication_status <> 'symbolized'",
      ).bind(now(), issueId),
    ]);
  } catch {
  }
}

async function loadFullEvent(bucket: R2Bucket | undefined, key: string | null): Promise<FullEventPayload | null> {
  if (!bucket || !key) return null;
  try {
    const obj = await bucket.get(key);
    if (!obj) return null;
    return JSON.parse(await obj.text()) as FullEventPayload;
  } catch {
    return null;
  }
}

type ResymbolicateEventRow = {
  id: string;
  engine: EngineId;
  error_name: string;
  message: string;
  frames_json: string;
  game_version: string;
  engine_context_json: string;
  has_minidump: number;
  r2_event_key: string | null;
  r2_minidump_key: string | null;
  crash_category: CrashCategory;
  symbolication_status: SymbolicationStatus;
};

export async function resymbolicateIssue(
  env: SymbolicatorEnv,
  scope: SymbolicatorScope,
  issueId: string,
): Promise<{
  issueId: string;
  eventId: string;
  symbolicationStatus: SymbolicationStatus;
  missingDebugIds: string[];
  frames: StackFrame[];
  crashCategory: CrashCategory;
}> {
  const issue = await env.DB.prepare(
    `SELECT id, engine, error_name, message, latest_version, crash_category, symbolication_status, sample_context_json
     FROM error_issues WHERE id = ? AND circle_id = ? AND project_id = ?`,
  ).bind(issueId, scope.circleId, scope.projectId).first<{
    id: string;
    engine: EngineId;
    error_name: string;
    message: string;
    latest_version: string;
    crash_category: CrashCategory;
    symbolication_status: SymbolicationStatus;
    sample_context_json: string;
  }>();
  if (!issue) {
    throw new ApiError(404, "ISSUE_NOT_FOUND", "エラーが見つかりません。");
  }

  const pendingMinidumpEvents = canInvokeSymbolicator(env)
    ? (await env.DB.prepare(
        `SELECT id, engine, error_name, message, frames_json, game_version, engine_context_json,
                has_minidump, r2_event_key, r2_minidump_key, crash_category, symbolication_status
         FROM error_events
         WHERE issue_id = ? AND project_id = ?
           AND has_minidump = 1
           AND symbolication_status = 'pending'
           AND r2_minidump_key IS NOT NULL
         ORDER BY received_at ASC, id ASC
         LIMIT 10`,
      ).bind(issueId, scope.projectId).all<ResymbolicateEventRow>()).results
    : [];

  if (pendingMinidumpEvents.length > 0) {
    let lastOutcome: SymbolicationOutcome | null = null;
    let lastEventId = pendingMinidumpEvents[0]!.id;
    let outcomeForOriginalIssue: SymbolicationOutcome | null = null;
    let eventIdForOriginalIssue = pendingMinidumpEvents[0]!.id;

    for (const pendingEv of pendingMinidumpEvents) {
      let pendingCtx: EngineContext = {};
      try { pendingCtx = JSON.parse(pendingEv.engine_context_json) as EngineContext; } catch {}
      const existingFullEvent = await loadFullEvent(env.CLIP_EVENTS, pendingEv.r2_event_key);
      const outcome = await symbolicateEventWithContainer(env, scope, {
        issueId,
        eventId: pendingEv.id,
        engine: pendingEv.engine,
        errorName: pendingEv.error_name,
        message: pendingEv.message,
        gameVersion: pendingEv.game_version || issue.latest_version,
        context: pendingCtx,
        hasMinidump: true,
        r2MinidumpKey: pendingEv.r2_minidump_key,
        r2EventKey: pendingEv.r2_event_key,
        existingFullEvent,
      });
      lastOutcome = outcome;
      lastEventId = pendingEv.id;
      if (outcome.resolvedIssueId === issueId) {
        outcomeForOriginalIssue = outcome;
        eventIdForOriginalIssue = pendingEv.id;
      }
      if (!outcome.attempted || outcome.symbolicationStatus === "pending") {
        break;
      }
    }

    const originalStillExists = await env.DB.prepare(
      "SELECT 1 FROM error_issues WHERE id = ?",
    ).bind(issueId).first();
    if (originalStillExists) {
      const chosen = outcomeForOriginalIssue ?? lastOutcome!;
      return {
        issueId,
        eventId: outcomeForOriginalIssue ? eventIdForOriginalIssue : lastEventId,
        symbolicationStatus: chosen.symbolicationStatus,
        missingDebugIds: chosen.missingDebugIds,
        frames: chosen.frames,
        crashCategory: chosen.crashCategory,
      };
    }

    return {
      issueId: lastOutcome!.resolvedIssueId,
      eventId: lastEventId,
      symbolicationStatus: lastOutcome!.symbolicationStatus,
      missingDebugIds: lastOutcome!.missingDebugIds,
      frames: lastOutcome!.frames,
      crashCategory: lastOutcome!.crashCategory,
    };
  }

  const event = await env.DB.prepare(
    `SELECT id, engine, error_name, message, frames_json, game_version, engine_context_json,
            has_minidump, r2_event_key, r2_minidump_key, crash_category, symbolication_status
     FROM error_events WHERE issue_id = ? AND project_id = ?
     ORDER BY received_at DESC, id DESC LIMIT 1`,
  ).bind(issueId, scope.projectId).first<ResymbolicateEventRow>();
  if (!event) {
    throw new ApiError(404, "EVENT_NOT_FOUND", "再シンボル化対象のイベントがありません。");
  }

  let frames: StackFrame[] = [];
  let context: EngineContext = {};
  try { frames = JSON.parse(event.frames_json) as StackFrame[]; } catch {}
  try { context = JSON.parse(event.engine_context_json) as EngineContext; } catch {}

  const hasJsFrames = frames.some((f) => /\.(?:m?js|cjs)$/iu.test(f.file.split("?", 1)[0] ?? ""));
  if (hasJsFrames && env.CLIP_SYMBOLS && event.has_minidump !== 1) {
    const sym = await symbolicateJsFrames(frames, async (lookup) => {
      let row: { r2_key: string } | null = null;
      if (lookup.debugId) {
        row = await env.DB.prepare(
          "SELECT r2_key FROM debug_files WHERE project_id = ? AND debug_id = ? AND file_type = 'sourcemap' LIMIT 1",
        ).bind(scope.projectId, lookup.debugId).first<{ r2_key: string }>();
      }
      if (!row && lookup.basename) {
        row = await env.DB.prepare(
          `SELECT r2_key FROM debug_files
           WHERE project_id = ? AND object_name IN (?, ?) AND file_type = 'sourcemap'
           ORDER BY uploaded_at DESC LIMIT 1`,
        ).bind(scope.projectId, lookup.basename, `${lookup.basename}.map`).first<{ r2_key: string }>();
      }
      if (!row) return null;
      const obj = await env.CLIP_SYMBOLS!.get(row.r2_key);
      if (!obj) return null;
      try { return parseSourceMapV3(await obj.text()); } catch { return null; }
    });

    if (sym.symbolizedCount > 0) {
      const updatedFrames = sym.frames;
      const stack = `${event.error_name}: ${event.message}\n${updatedFrames.map((f) => `    at ${f.fn || "<anonymous>"} (${f.file}${f.line !== null ? `:${f.line}${f.col !== null ? `:${f.col}` : ""}` : ""})`).join("\n")}`.slice(0, 16000);
      const culprit = buildCulprit(event.engine, updatedFrames, context);
      const framesJson = JSON.stringify(updatedFrames);
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE error_events SET frames_json = ?, stack = ?, symbolication_status = 'symbolized' WHERE id = ?",
        ).bind(framesJson, stack, event.id),
        env.DB.prepare(
          `UPDATE error_issues
           SET sample_frames_json = ?, sample_stack = ?, culprit = CASE WHEN ? <> '' THEN ? ELSE culprit END,
               symbolication_status = 'symbolized', missing_debug_ids_json = '[]', updated_at = ?
           WHERE id = ?`,
        ).bind(framesJson, stack, culprit, culprit, now(), issueId),
      ]);
      return {
        issueId,
        eventId: event.id,
        symbolicationStatus: "symbolized",
        missingDebugIds: [],
        frames: updatedFrames,
        crashCategory: issue.crash_category,
      };
    }
  }

  const existingFull = await loadFullEvent(env.CLIP_EVENTS, event.r2_event_key);
  const hasNativeSignal = event.has_minidump === 1
    || frames.some((f) => Boolean(f.instructionAddr) || /^0x[0-9a-f]+$/iu.test(f.fn) || /^0x[0-9a-f]+$/iu.test(f.file))
    || (existingFull?.threads?.some((t) =>
      t.frames.some((f) => Boolean(f.instructionAddr) || /^0x[0-9a-f]+$/iu.test(f.fn) || /^0x[0-9a-f]+$/iu.test(f.file)),
    ) ?? false)
    || (existingFull?.debugMeta?.images?.length ?? 0) > 0
    || (existingFull?.modules?.length ?? 0) > 0;

  if (!hasNativeSignal && hasJsFrames) {
    if (issue.symbolication_status !== "missing_symbols" && issue.symbolication_status !== "symbolized") {
      await env.DB.batch([
        env.DB.prepare("UPDATE error_events SET symbolication_status = 'missing_symbols' WHERE id = ?").bind(event.id),
        env.DB.prepare("UPDATE error_issues SET symbolication_status = 'missing_symbols', updated_at = ? WHERE id = ?").bind(now(), issueId),
      ]);
    }
    return {
      issueId,
      eventId: event.id,
      symbolicationStatus: "missing_symbols",
      missingDebugIds: [],
      frames,
      crashCategory: issue.crash_category,
    };
  }

  if (hasNativeSignal && canInvokeSymbolicator(env)) {
    const outcome = await symbolicateEventWithContainer(env, scope, {
      issueId,
      eventId: event.id,
      engine: event.engine,
      errorName: event.error_name,
      message: event.message,
      gameVersion: event.game_version || issue.latest_version,
      context,
      hasMinidump: event.has_minidump === 1,
      r2MinidumpKey: event.r2_minidump_key,
      r2EventKey: event.r2_event_key,
      existingFullEvent: existingFull,
    });
    return {
      issueId: outcome.resolvedIssueId,
      eventId: event.id,
      symbolicationStatus: outcome.symbolicationStatus,
      missingDebugIds: outcome.missingDebugIds,
      frames: outcome.frames,
      crashCategory: outcome.crashCategory,
    };
  }

  const il2cppMap = await loadProjectIl2CppMap(env, scope.projectId, event.game_version || issue.latest_version);
  if (il2cppMap && frames.length > 0) {
    const reversed = applyIl2CppReverseMapping(frames, il2cppMap);
    if (reversed.mappedCount > 0) {
      const framesJson = JSON.stringify(reversed.frames);
      const stack = `${event.error_name}: ${event.message}\n${reversed.frames.map((f) => `    ${f.raw}`).join("\n")}`.slice(0, 16000);
      await env.DB.batch([
        env.DB.prepare("UPDATE error_events SET frames_json = ?, stack = ?, symbolication_status = 'symbolized' WHERE id = ?")
          .bind(framesJson, stack, event.id),
        env.DB.prepare("UPDATE error_issues SET sample_frames_json = ?, sample_stack = ?, symbolication_status = 'symbolized', missing_debug_ids_json = '[]', updated_at = ? WHERE id = ?")
          .bind(framesJson, stack, now(), issueId),
      ]);
      return {
        issueId,
        eventId: event.id,
        symbolicationStatus: "symbolized",
        missingDebugIds: [],
        frames: reversed.frames,
        crashCategory: issue.crash_category,
      };
    }
  }

  return {
    issueId,
    eventId: event.id,
    symbolicationStatus: issue.symbolication_status,
    missingDebugIds: [],
    frames,
    crashCategory: issue.crash_category,
  };
}

export async function listDebugFiles(
  db: D1Database,
  scope: SymbolicatorScope,
  limit = 100,
): Promise<DebugFileSummary[]> {
  const clamped = Math.min(Math.max(limit, 1), 200);
  const rows = (await db.prepare(
    `SELECT id, debug_id, code_id, file_type, arch, object_name, release, size_bytes, sha256, uploaded_at
     FROM debug_files
     WHERE project_id = ? AND circle_id = ?
     ORDER BY uploaded_at DESC
     LIMIT ?`,
  ).bind(scope.projectId, scope.circleId, clamped).all<{
    id: string;
    debug_id: string;
    code_id: string | null;
    file_type: DebugFileType;
    arch: string | null;
    object_name: string;
    release: string;
    size_bytes: number;
    sha256: string;
    uploaded_at: number;
  }>()).results;

  return rows.map((row) => ({
    id: row.id,
    debugId: row.debug_id,
    codeId: row.code_id,
    fileType: row.file_type,
    arch: row.arch,
    objectName: row.object_name,
    release: row.release,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    uploadedAt: Number(row.uploaded_at),
  }));
}

export async function checkMissingSymbols(
  env: Pick<ClipEnv, "DB" | "APP_ORIGIN">,
  scope: SymbolicatorScope,
): Promise<{
  missing: MissingSymbolSummary[];
  pendingIssueCount: number;
  missingSymbolIssueCount: number;
  uploadCommandExample: string;
}> {
  const [issuesRes, uploadedRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id, symbolication_status, missing_debug_ids_json, culprit
       FROM error_issues
       WHERE project_id = ? AND circle_id = ?
         AND symbolication_status IN ('missing_symbols', 'pending')
       ORDER BY last_seen_at DESC
       LIMIT 200`,
    ).bind(scope.projectId, scope.circleId),
    env.DB.prepare(
      `SELECT debug_id FROM debug_files WHERE project_id = ? AND circle_id = ?`,
    ).bind(scope.projectId, scope.circleId),
  ]);

  const uploadedNorm = new Set<string>(
    ((uploadedRes?.results ?? []) as Array<{ debug_id: string }>).map((r) => normalizeDebugIdKey(r.debug_id)),
  );

  const byDebugId = new Map<string, { debugId: string; moduleName: string; count: number; sampleIssueId: string }>();
  let pendingIssueCount = 0;
  let missingSymbolIssueCount = 0;

  for (const row of (issuesRes?.results ?? []) as Array<{
    id: string;
    symbolication_status: string;
    missing_debug_ids_json: string | null;
    culprit: string;
  }>) {
    if (row.symbolication_status === "pending") pendingIssueCount += 1;
    if (row.symbolication_status === "missing_symbols") missingSymbolIssueCount += 1;

    let ids: string[] = [];
    try {
      const parsed = JSON.parse(row.missing_debug_ids_json ?? "[]");
      if (Array.isArray(parsed)) ids = parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
    } catch {
    }

    for (const debugId of ids) {
      const norm = normalizeDebugIdKey(debugId);
      if (uploadedNorm.has(norm)) continue;
      const existing = byDebugId.get(norm);
      if (existing) {
        existing.count += 1;
      } else {
        byDebugId.set(norm, {
          debugId,
          moduleName: row.culprit || "native-module",
          count: 1,
          sampleIssueId: row.id,
        });
      }
    }
  }

  const origin = env.APP_ORIGIN.replace(/\/+$/u, "");
  const uploadCommandExample = `sentry-cli --url ${origin} debug-files upload --org ${scope.circleId} --project ${scope.projectId} ./symbols`;
  const missing: MissingSymbolSummary[] = [...byDebugId.values()]
    .sort((a, b) => b.count - a.count)
    .map((entry) => ({
      debugId: entry.debugId,
      moduleName: entry.moduleName,
      affectedIssues: entry.count,
      sampleIssueId: entry.sampleIssueId,
      uploadCommand: uploadCommandExample,
    }));

  return {
    missing,
    pendingIssueCount,
    missingSymbolIssueCount,
    uploadCommandExample,
  };
}
