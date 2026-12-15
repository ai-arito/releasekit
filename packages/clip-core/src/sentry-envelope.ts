import {
  ENGINES,
  MAX_BREADCRUMBS,
  MAX_R2_BREADCRUMBS,
  MAX_STACK_FRAMES,
  classifyCrashCategory,
  isInAppFrameForEngine,
  normalizeFrameFilePath,
  parseStackFrames,
  sanitizeBreadcrumbs,
  sanitizeEngineContext,
  scrubPiiText,
  type Breadcrumb,
  type CrashCategory,
  type EngineContext,
  type EngineId,
  type EventLevel,
  type EventThreadRecord,
  type StackFrame,
  type SymbolicationStatus,
} from "./clip-sentry";
import { ApiError } from "./http";
import { decodeMsgpackSequence, decodeMsgpackValue } from "./msgpack";

export const ENVELOPE_COMPRESSED_MAX_BYTES = 20 * 1024 * 1024;
export const ENVELOPE_DECOMPRESSED_MAX_BYTES = 25 * 1024 * 1024;
export const STORE_MAX_BYTES = 1 * 1024 * 1024;
export const EVENT_ITEM_MAX_BYTES = STORE_MAX_BYTES;
export const MAX_EVENTS_PER_ENVELOPE = 10;
export const MINIDUMP_MAX_BYTES = 20 * 1024 * 1024;
export const UNREAL_REPORT_MAX_BYTES = MINIDUMP_MAX_BYTES + 2 * 1024 * 1024;
export const UNREAL_XML_MAX_BYTES = 2 * 1024 * 1024;
export const ATTACHMENT_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_TOTAL_MAX_BYTES = 10 * 1024 * 1024;
export const MAX_EVENT_METADATA_JSON_BYTES = 8 * 1024;
export const MAX_FEEDBACK_MESSAGE_LENGTH = 4096;

const BASE_MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/iu;
const STRUCTURED_MAX_DEPTH = 4;
const STRUCTURED_MAX_KEYS = 50;
const STRUCTURED_MAX_ARRAY = 50;
const STRUCTURED_MAX_STRING = 500;

const textDecoder = new TextDecoder("utf-8", { fatal: false });
const textEncoder = new TextEncoder();

export type SentryEnvelopeHeader = {
  event_id?: string;
  dsn?: string;
  sent_at?: string;
  sdk?: { name?: string; version?: string };
  [key: string]: unknown;
};

export type SentryEnvelopeItemHeader = {
  type: string;
  length?: number;
  filename?: string;
  content_type?: string;
  attachment_type?: string;
  [key: string]: unknown;
};

export type SentryEnvelopeItem = {
  header: SentryEnvelopeItemHeader;
  payload: Uint8Array;
};

export type ParsedSentryEnvelope = {
  header: SentryEnvelopeHeader;
  items: SentryEnvelopeItem[];
};

export type SessionReleaseDelta = {
  sid?: string;
  version: string;
  environment: string;
  totalDelta: number;
  crashedDelta: number;
  erroredDelta: number;
  abnormalDelta: number;
};

export type NormalizedSentryFeedback = {
  feedbackId: string;
  externalId: string;
  associatedEventId: string | null;
  message: string;
  contactName: string;
  contactEmail: string;
  gameVersion: string;
  environment: string;
  engine: EngineId;
  contexts: Record<string, unknown>;
  tags: Record<string, string>;
  occurredAt: number;
};

export type NormalizedSentryEvent = {
  eventId: string;
  externalId: string;
  externalRevision: number;
  occurrences: number;
  engine: EngineId;
  engineVersion: string;
  gameVersion: string;
  environment: string;
  level: EventLevel;
  handled: boolean;
  errorName: string;
  message: string;
  stack: string;
  frames: StackFrame[];
  threads: EventThreadRecord[];
  context: EngineContext;
  breadcrumbs: Breadcrumb[];
  fullBreadcrumbs: Breadcrumb[];
  tags: Record<string, string>;
  contexts: Record<string, unknown>;
  customContexts: Record<string, unknown>;
  debugMetaImages: Array<Record<string, unknown>>;
  debugIdByFilename: Map<string, string>;
  missingDebugIds: string[];
  symbolicationStatus: SymbolicationStatus;
  crashCategory: CrashCategory;
  osName: string;
  osVersion: string;
  gpuName: string;
  platform: string;
  userAgent: string;
  reporterId?: string;
  occurredAt: number;
  customFingerprint?: string[];
  hasMinidump: boolean;
};

export function extractSentryAuthKey(request: Request): string | null {
  const sentryAuth = request.headers.get("X-Sentry-Auth") ?? request.headers.get("x-sentry-auth");
  if (sentryAuth) {
    const match = /\bsentry_key=([^,\s]+)/iu.exec(sentryAuth);
    if (match?.[1]) return match[1].trim();
  }
  const url = new URL(request.url);
  const queryKey = url.searchParams.get("sentry_key")?.trim();
  if (queryKey) return queryKey;
  const authHeader = request.headers.get("Authorization") ?? "";
  const bearer = /^Bearer\s+(\S+)$/iu.exec(authHeader)?.[1];
  if (bearer) return bearer.trim();
  const sentryBearer = /^Sentry\s+.*\bsentry_key=([^,\s]+)/iu.exec(authHeader)?.[1];
  if (sentryBearer) return sentryBearer.trim();
  return null;
}

export async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(499, "REQUEST_ABORTED", "送信が中断されました。");
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(413, "PAYLOAD_TOO_LARGE", `データサイズが上限（${Math.round(maxBytes / (1024 * 1024))}MiB）を超えています。`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function hasZlibDeflateHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 2) return false;
  const cmf = bytes[0]!;
  const flg = bytes[1]!;
  return (cmf & 0x0f) === 8 && (cmf >> 4) <= 7 && (((cmf << 8) | flg) % 31) === 0;
}

function createCompressedLimitTransform(
  maxBytes: number,
  signal: AbortSignal | undefined,
  state: { sawBytes: boolean; error: ApiError | null },
): TransformStream<Uint8Array, Uint8Array> {
  let total = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (signal?.aborted) {
        const err = new ApiError(499, "REQUEST_ABORTED", "送信が中断されました。");
        state.error = err;
        controller.error(err);
        return;
      }
      if (!chunk || chunk.byteLength === 0) return;
      state.sawBytes = true;
      total += chunk.byteLength;
      if (total > maxBytes) {
        const err = new ApiError(
          413,
          "PAYLOAD_TOO_LARGE",
          `データサイズが上限（${Math.round(maxBytes / (1024 * 1024))}MiB）を超えています。`,
        );
        state.error = err;
        controller.error(err);
        return;
      }
      controller.enqueue(chunk);
    },
  });
}

async function decompressStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  format: "gzip" | "deflate" | "deflate-raw",
  compressedMax: number,
  decompressedMax: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const state = { sawBytes: false, error: null as ApiError | null };
  const limited = stream.pipeThrough(createCompressedLimitTransform(compressedMax, signal, state));
  const decompressed = limited.pipeThrough(
    new DecompressionStream(format) as unknown as TransformStream<Uint8Array, Uint8Array>,
  );
  try {
    return await readStreamWithLimit(decompressed, decompressedMax, signal);
  } catch (err) {
    if (state.error) throw state.error;
    if (!state.sawBytes && !(err instanceof ApiError)) {
      return new Uint8Array(0);
    }
    throw err;
  }
}

async function peekStreamPrefix(
  stream: ReadableStream<Uint8Array>,
  minBytes: number,
  compressedMax: number,
  signal?: AbortSignal,
): Promise<{ prefix: Uint8Array; reader: ReadableStreamDefaultReader<Uint8Array>; done: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let done = false;
  try {
    while (total < minBytes) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(499, "REQUEST_ABORTED", "送信が中断されました。");
      }
      const res = await reader.read();
      if (res.done) {
        done = true;
        break;
      }
      if (!res.value || res.value.byteLength === 0) continue;
      total += res.value.byteLength;
      if (total > compressedMax) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(
          413,
          "PAYLOAD_TOO_LARGE",
          `データサイズが上限（${Math.round(compressedMax / (1024 * 1024))}MiB）を超えています。`,
        );
      }
      chunks.push(res.value);
    }
  } catch (err) {
    reader.releaseLock();
    throw err;
  }
  let prefix: Uint8Array;
  if (chunks.length === 0) {
    prefix = new Uint8Array(0);
  } else if (chunks.length === 1) {
    prefix = chunks[0]!;
  } else {
    prefix = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      prefix.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }
  return { prefix, reader, done };
}

function createReplayStream(
  prefix: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  done: boolean,
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  let sentPrefix = false;
  let lockReleased = false;
  const release = () => {
    if (!lockReleased) {
      lockReleased = true;
      reader.releaseLock();
    }
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!sentPrefix) {
        sentPrefix = true;
        if (prefix.byteLength > 0) {
          controller.enqueue(prefix);
          if (done) {
            release();
            controller.close();
          }
          return;
        }
      }
      if (done) {
        release();
        controller.close();
        return;
      }
      while (true) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => undefined);
          release();
          controller.error(new ApiError(499, "REQUEST_ABORTED", "送信が中断されました。"));
          return;
        }
        const res = await reader.read();
        if (res.done) {
          release();
          controller.close();
          return;
        }
        if (res.value && res.value.byteLength > 0) {
          controller.enqueue(res.value);
          return;
        }
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        release();
      }
    },
  });
}

export async function readAndDecompressRequestBytes(
  request: Request,
  options: {
    compressedMaxBytes?: number;
    decompressedMaxBytes?: number;
  } = {},
): Promise<Uint8Array> {
  const compressedMax = options.compressedMaxBytes ?? ENVELOPE_COMPRESSED_MAX_BYTES;
  const decompressedMax = options.decompressedMaxBytes ?? ENVELOPE_DECOMPRESSED_MAX_BYTES;

  const declaredLength = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > compressedMax) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", `データサイズが上限（${Math.round(compressedMax / (1024 * 1024))}MiB）を超えています。`);
  }

  if (!request.body) return new Uint8Array(0);

  const encoding = (request.headers.get("Content-Encoding") ?? "").trim().toLowerCase();
  if (encoding === "gzip" || encoding === "x-gzip") {
    try {
      return await decompressStreamWithLimit(request.body, "gzip", compressedMax, decompressedMax, request.signal);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(400, "INVALID_COMPRESSION", "gzip データの展開に失敗しました。");
    }
  }
  if (encoding === "deflate") {
    const { prefix, reader, done } = await peekStreamPrefix(request.body, 2, compressedMax, request.signal);
    if (prefix.byteLength === 0 && done) {
      reader.releaseLock();
      return new Uint8Array(0);
    }
    const preferredFormat = hasZlibDeflateHeader(prefix) ? "deflate" : "deflate-raw";
    const replay = createReplayStream(prefix, reader, done, request.signal);
    try {
      return await decompressStreamWithLimit(replay, preferredFormat, compressedMax, decompressedMax, request.signal);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (done && preferredFormat === "deflate") {
        try {
          const singleChunk = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(prefix);
              c.close();
            },
          });
          return await decompressStreamWithLimit(singleChunk, "deflate-raw", compressedMax, decompressedMax, request.signal);
        } catch (innerErr) {
          if (innerErr instanceof ApiError) throw innerErr;
        }
      }
      throw new ApiError(400, "INVALID_COMPRESSION", "deflate データの展開に失敗しました。");
    }
  }

  const { prefix, reader, done } = await peekStreamPrefix(request.body, 2, compressedMax, request.signal);
  if (prefix.byteLength === 0 && done) {
    reader.releaseLock();
    return new Uint8Array(0);
  }
  const replay = createReplayStream(prefix, reader, done, request.signal);
  if (!encoding && isGzipBytes(prefix)) {
    try {
      return await decompressStreamWithLimit(replay, "gzip", compressedMax, decompressedMax, request.signal);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(400, "INVALID_COMPRESSION", "gzip データの展開に失敗しました。");
    }
  }
  return readStreamWithLimit(replay, Math.min(compressedMax, decompressedMax), request.signal);
}

function findByte(bytes: Uint8Array, needle: number, start: number): number {
  for (let i = start; i < bytes.byteLength; i += 1) {
    if (bytes[i] === needle) return i;
  }
  return -1;
}

function trimLineEnd(bytes: Uint8Array, start: number, end: number): Uint8Array {
  let actualEnd = end;
  if (actualEnd > start && bytes[actualEnd - 1] === 0x0d) {
    actualEnd -= 1;
  }
  return bytes.subarray(start, actualEnd);
}

export function parseSentryEnvelope(bytes: Uint8Array): ParsedSentryEnvelope {
  if (bytes.byteLength === 0) {
    throw new ApiError(400, "INVALID_ENVELOPE", "空の Envelope は処理できません。");
  }

  let cursor = 0;
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    cursor = 3;
  }

  const headerNewline = findByte(bytes, 0x0a, cursor);
  const headerSlice = headerNewline === -1
    ? trimLineEnd(bytes, cursor, bytes.byteLength)
    : trimLineEnd(bytes, cursor, headerNewline);

  let header: SentryEnvelopeHeader;
  try {
    const parsed = JSON.parse(textDecoder.decode(headerSlice));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Header must be object");
    }
    header = parsed as SentryEnvelopeHeader;
  } catch {
    throw new ApiError(400, "INVALID_ENVELOPE", "Envelope ヘッダーの JSON が不正です。");
  }

  if (headerNewline === -1) {
    return { header, items: [] };
  }
  cursor = headerNewline + 1;

  const items: SentryEnvelopeItem[] = [];
  const MAX_ITEMS = 64;

  while (cursor < bytes.byteLength) {
    while (cursor < bytes.byteLength && (bytes[cursor] === 0x0a || bytes[cursor] === 0x0d)) {
      cursor += 1;
    }
    if (cursor >= bytes.byteLength) break;
    if (items.length >= MAX_ITEMS) break;

    const itemHeaderEnd = findByte(bytes, 0x0a, cursor);
    const itemHeaderSlice = itemHeaderEnd === -1
      ? trimLineEnd(bytes, cursor, bytes.byteLength)
      : trimLineEnd(bytes, cursor, itemHeaderEnd);

    let itemHeader: SentryEnvelopeItemHeader;
    try {
      const parsed = JSON.parse(textDecoder.decode(itemHeaderSlice));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== "string") {
        throw new Error("Invalid item header");
      }
      itemHeader = parsed as SentryEnvelopeItemHeader;
    } catch {
      throw new ApiError(400, "INVALID_ENVELOPE", "Envelope アイテムヘッダーが不正です。");
    }

    if (itemHeaderEnd === -1) {
      items.push({ header: itemHeader, payload: new Uint8Array(0) });
      break;
    }
    cursor = itemHeaderEnd + 1;

    if (typeof itemHeader.length === "number") {
      if (!Number.isInteger(itemHeader.length) || itemHeader.length < 0) {
        throw new ApiError(400, "INVALID_ENVELOPE", "Envelope アイテム長が不正です。");
      }
      const payloadEnd = cursor + itemHeader.length;
      if (payloadEnd > bytes.byteLength) {
        throw new ApiError(400, "INVALID_ENVELOPE", "Envelope アイテム長がペイロード末尾を超えています。");
      }
      const payload = bytes.subarray(cursor, payloadEnd);
      items.push({ header: itemHeader, payload });
      cursor = payloadEnd;
      if (cursor < bytes.byteLength && bytes[cursor] === 0x0d) cursor += 1;
      if (cursor < bytes.byteLength && bytes[cursor] === 0x0a) cursor += 1;
    } else {
      const payloadEnd = findByte(bytes, 0x0a, cursor);
      if (payloadEnd === -1) {
        const payload = trimLineEnd(bytes, cursor, bytes.byteLength);
        items.push({ header: itemHeader, payload });
        cursor = bytes.byteLength;
      } else {
        const payload = trimLineEnd(bytes, cursor, payloadEnd);
        items.push({ header: itemHeader, payload });
        cursor = payloadEnd + 1;
      }
    }
  }

  return { header, items };
}

export function buildSentryEnvelopeBytes(
  header: SentryEnvelopeHeader,
  items: readonly { header: SentryEnvelopeItemHeader; payload: Uint8Array }[],
): Uint8Array {
  const chunks: Uint8Array[] = [textEncoder.encode(`${JSON.stringify(header)}\n`)];
  const newline = new Uint8Array([0x0a]);
  for (const item of items) {
    const hdr = { ...item.header, length: item.payload.byteLength };
    chunks.push(textEncoder.encode(`${JSON.stringify(hdr)}\n`));
    chunks.push(item.payload);
    chunks.push(newline);
  }
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function isMinidumpBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4
    && bytes[0] === 0x4d
    && bytes[1] === 0x44
    && bytes[2] === 0x4d
    && bytes[3] === 0x50;
}

function cleanSingle(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return scrubPiiText(value).replace(/[\r\n\u0000]+/gu, " ").trim().slice(0, maxLen);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function inferEngineFromSentryEvent(
  raw: Record<string, unknown>,
  envelopeHeader?: SentryEnvelopeHeader,
): EngineId {
  const tags = asRecord(raw.tags);
  const tagEngine = typeof tags?.engine === "string" ? tags.engine.toLowerCase() : "";
  if ((ENGINES as readonly string[]).includes(tagEngine)) return tagEngine as EngineId;

  const contexts = asRecord(raw.contexts);
  if (contexts?.rpgmaker) return "rpgmaker";
  if (contexts?.tyrano) return "tyrano";
  if (contexts?.unity) return "unity";
  if (contexts?.unreal) return "unreal";
  if (contexts?.godot || contexts?.godot_engine) return "godot";

  const sdk = asRecord(raw.sdk) ?? asRecord(envelopeHeader?.sdk);
  const sdkName = typeof sdk?.name === "string" ? sdk.name.toLowerCase() : "";
  if (sdkName.includes("rpgmaker")) return "rpgmaker";
  if (sdkName.includes("tyrano")) return "tyrano";
  if (sdkName.includes("unity")) return "unity";
  if (sdkName.includes("unreal")) return "unreal";
  if (sdkName.includes("godot")) return "godot";
  if (sdkName.includes("javascript") || sdkName.includes("browser") || sdkName.includes("react")) return "web";

  const platform = typeof raw.platform === "string" ? raw.platform.toLowerCase() : "";
  if (platform === "javascript") return "web";
  return "custom";
}

function parseTimestampMs(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Sentry timestamps are usually seconds (epoch ~1.7e9), whereas JS ms is ~1.7e12
    if (value > 1e11) return Math.round(value);
    if (value > 1e8) return Math.round(value * 1000);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function normalizeLevel(value: unknown): EventLevel {
  if (value === "fatal" || value === "error" || value === "warning" || value === "info") return value;
  if (value === "warn") return "warning";
  if (value === "debug" || value === "log") return "info";
  return "error";
}

function parseSentryFrames(
  rawFrames: unknown,
  engine: EngineId,
): { frames: StackFrame[]; hasUnsymbolicatedNative: boolean } {
  if (!Array.isArray(rawFrames)) return { frames: [], hasUnsymbolicatedNative: false };
  // Sentry sends stacktrace.frames oldest-first; reverse so index 0 is top-most (crash frame)
  const ordered = [...rawFrames].reverse().slice(0, MAX_STACK_FRAMES);
  const frames: StackFrame[] = [];
  let hasUnsymbolicatedNative = false;

  for (const item of ordered) {
    const rec = asRecord(item);
    if (!rec) continue;
    const rawFile = cleanSingle(rec.filename ?? rec.abs_path ?? rec.module ?? rec.package ?? "", 500);
    const file = rawFile ? normalizeFrameFilePath(rawFile) : "";
    const fn = cleanSingle(rec.function ?? "", 300);
    const line = typeof rec.lineno === "number" && Number.isFinite(rec.lineno) ? Math.trunc(rec.lineno) : null;
    const col = typeof rec.colno === "number" && Number.isFinite(rec.colno) ? Math.trunc(rec.colno) : null;
    const instructionAddr = typeof rec.instruction_addr === "string" ? cleanSingle(rec.instruction_addr, 64) : "";
    const moduleName = typeof rec.module === "string" ? rec.module : undefined;
    const hasSourceLocation = Boolean(cleanSingle(rec.filename ?? rec.abs_path ?? "", 500));

    if (
      instructionAddr
      && (!fn || fn === "<unknown>" || fn === "<anonymous>" || /^0x[0-9a-f]+$/iu.test(fn))
      && !hasSourceLocation
    ) {
      hasUnsymbolicatedNative = true;
    }

    const explicitInApp = typeof rec.in_app === "boolean" ? rec.in_app : null;
    const inApp = explicitInApp !== null
      ? explicitInApp
      : isInAppFrameForEngine(engine, file, fn, moduleName);

    const loc = file
      ? `${file}${line !== null ? `:${line}${col !== null ? `:${col}` : ""}` : ""}`
      : instructionAddr || "<unknown>";
    const rawLine = fn ? `at ${fn} (${loc})` : `at ${loc}`;

    frames.push({
      fn: fn || (instructionAddr ? instructionAddr : "<anonymous>"),
      file: file || instructionAddr,
      line,
      col,
      raw: rawLine,
      inApp,
      ...(instructionAddr ? { instructionAddr } : {}),
    });
  }

  return { frames, hasUnsymbolicatedNative };
}

function formatFramesAsStack(errorName: string, message: string, frames: readonly StackFrame[]): string {
  if (frames.length === 0) return "";
  return `${errorName}: ${message}\n${frames.map((f) => `    ${f.raw}`).join("\n")}`.slice(0, 16000);
}

function parseSentryBreadcrumbs(raw: unknown, nowMs: number): Breadcrumb[] {
  const container = asRecord(raw);
  const list = Array.isArray(raw) ? raw : Array.isArray(container?.values) ? container.values : [];
  const out: Breadcrumb[] = [];
  for (const item of list.slice(-MAX_R2_BREADCRUMBS)) {
    const rec = asRecord(item);
    if (!rec) continue;
    const rawCat = typeof rec.category === "string" && rec.category.trim()
      ? rec.category.trim().toLowerCase().replace(/[^a-z0-9_.-]/gu, "_").slice(0, 32)
      : "default";
    const category = rawCat || "default";
    const msg = cleanSingle(rec.message ?? rec.type ?? category, 300) || category;
    const t = parseTimestampMs(rec.timestamp ?? rec.t, nowMs);
    let cleanData: Record<string, string | number | boolean | null> | undefined;
    const rawData = asRecord(rec.data);
    if (rawData) {
      const entries: Array<[string, string | number | boolean | null]> = [];
      for (const [k, v] of Object.entries(rawData)) {
        if (entries.length >= 10) break;
        const safeKey = k.replace(/[^A-Za-z0-9_.-]/gu, "_").slice(0, 40);
        if (!safeKey) continue;
        if (typeof v === "string") entries.push([safeKey, cleanSingle(v, 200)]);
        else if (typeof v === "number" && Number.isFinite(v)) entries.push([safeKey, v]);
        else if (typeof v === "boolean" || v === null) entries.push([safeKey, v]);
      }
      if (entries.length > 0) cleanData = Object.fromEntries(entries);
    }
    out.push({ t, category, message: msg, ...(cleanData ? { data: cleanData } : {}) });
  }
  return out;
}

function extractFlatEngineContext(engine: EngineId, contexts: Record<string, unknown>, tags: Record<string, string>, raw: Record<string, unknown>): EngineContext {
  const result: Record<string, string | number | boolean | null> = {};
  const addFrom = (obj: Record<string, unknown> | null) => {
    if (!obj) return;
    for (const [k, v] of Object.entries(obj)) {
      if (Object.keys(result).length >= 30) break;
      const safeKey = k.replace(/[^A-Za-z0-9_.-]/gu, "_").slice(0, 64);
      if (!safeKey || safeKey in result) continue;
      if (typeof v === "string") result[safeKey] = cleanSingle(v, 500);
      else if (typeof v === "number" && Number.isFinite(v)) result[safeKey] = v;
      else if (typeof v === "boolean" || v === null) result[safeKey] = v;
    }
  };

  addFrom(asRecord(contexts[engine]));
  addFrom(asRecord(contexts.game));
  addFrom(asRecord(contexts.scene));
  addFrom(asRecord(raw.extra));
  if (tags.scene && !("scene" in result)) result.scene = tags.scene;
  if (tags.level && !("level" in result)) result.level = tags.level;
  if (tags.scenario && !("scenario" in result)) result.scenario = tags.scenario;
  return sanitizeEngineContext(result);
}

function scrubPiiString(value: string, maxLen = STRUCTURED_MAX_STRING): string {
  return scrubPiiText(value)
    .replace(/[\r\n\u0000]+/gu, " ")
    .trim()
    .slice(0, maxLen);
}

const FORBIDDEN_OBJ_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function sanitizeStructuredValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return scrubPiiString(value, STRUCTURED_MAX_STRING);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (depth >= STRUCTURED_MAX_DEPTH) return "[truncated]";

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    const limit = Math.min(value.length, STRUCTURED_MAX_ARRAY);
    for (let i = 0; i < limit; i += 1) {
      out.push(sanitizeStructuredValue(value[i], depth + 1));
    }
    return out;
  }

  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(rec)) {
      if (count >= STRUCTURED_MAX_KEYS) break;
      const safeKey = k.replace(/[\r\n\u0000]+/gu, "").trim().slice(0, 64);
      if (!safeKey || FORBIDDEN_OBJ_KEYS.has(safeKey)) continue;
      out[safeKey] = sanitizeStructuredValue(v, depth + 1);
      count += 1;
    }
    return out;
  }

  return scrubPiiString(String(value), STRUCTURED_MAX_STRING);
}

export function sanitizeStructuredRecord(value: Record<string, unknown>): Record<string, unknown> {
  return sanitizeStructuredValue(value, 0) as Record<string, unknown>;
}

const RESERVED_CONTEXT_KEYS = new Set([
  "os",
  "gpu",
  "device",
  "browser",
  "runtime",
  "app",
  "trace",
  "culture",
  "feedback",
  "rpgmaker",
  "tyrano",
  "unity",
  "unreal",
  "web",
  "custom",
  "game",
  "scene",
]);

export function extractCustomContexts(contexts: Record<string, unknown>): Record<string, unknown> {
  const custom: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(contexts)) {
    if (!k || FORBIDDEN_OBJ_KEYS.has(k)) continue;
    if (RESERVED_CONTEXT_KEYS.has(k.toLowerCase())) continue;
    custom[k] = v;
  }
  return custom;
}

export function serializeBoundedJsonRecord(
  record: Readonly<Record<string, unknown>>,
  maxBytes = MAX_EVENT_METADATA_JSON_BYTES,
): string {
  const full = JSON.stringify(record);
  if (textEncoder.encode(full).byteLength <= maxBytes) {
    return full;
  }
  const bounded: Record<string, unknown> = {};
  let truncated = false;
  for (const [k, v] of Object.entries(record)) {
    if (FORBIDDEN_OBJ_KEYS.has(k)) continue;
    const candidate = { ...bounded, [k]: v, _truncated: true };
    if (textEncoder.encode(JSON.stringify(candidate)).byteLength <= maxBytes) {
      bounded[k] = v;
    } else {
      truncated = true;
    }
  }
  if (truncated) {
    const withMarker = { ...bounded, _truncated: true };
    if (textEncoder.encode(JSON.stringify(withMarker)).byteLength <= maxBytes) {
      return JSON.stringify(withMarker);
    }
  }
  return JSON.stringify(bounded);
}

export function normalizeSentryExternalId(rawEventId: unknown, fallbackUuid: string): string {
  if (typeof rawEventId === "string" && rawEventId.trim()) {
    const trimmed = rawEventId.trim();
    const cleanHex = trimmed.replaceAll("-", "").toLowerCase();
    if (/^[a-f0-9]{32}$/u.test(cleanHex)) {
      return cleanHex;
    }
    if (/^[A-Za-z0-9_.-]{8,128}$/u.test(trimmed)) {
      return trimmed;
    }
  }
  return fallbackUuid.replaceAll("-", "");
}

export function normalizeSentryEventPayload(
  raw: Record<string, unknown>,
  options: {
    envelopeHeader?: SentryEnvelopeHeader;
    fallbackUserAgent?: string;
    receivedAt?: number;
    hasMinidump?: boolean;
    inheritEnvelopeEventId?: boolean;
  } = {},
): NormalizedSentryEvent {
  const receivedAt = options.receivedAt ?? Date.now();
  const engine = inferEngineFromSentryEvent(raw, options.envelopeHeader);

  const eventId = crypto.randomUUID();
  const inheritHeaderId = options.inheritEnvelopeEventId !== false;
  const rawEventId = typeof raw.event_id === "string" && raw.event_id.trim()
    ? raw.event_id
    : (inheritHeaderId && typeof options.envelopeHeader?.event_id === "string" ? options.envelopeHeader.event_id : "");
  const externalId = normalizeSentryExternalId(rawEventId, eventId);

  const rawContexts = asRecord(raw.contexts) ?? {};
  const contexts = sanitizeStructuredRecord(rawContexts);
  const customContexts = extractCustomContexts(contexts);
  const rawTags = asRecord(raw.tags) ?? {};
  const tags: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawTags)) {
    if (Object.keys(tags).length >= 50) break;
    if (v === null || v === undefined) continue;
    const safeKey = k.replace(/[\r\n\u0000]+/gu, "").trim().slice(0, 64);
    if (!safeKey || FORBIDDEN_OBJ_KEYS.has(safeKey)) continue;
    tags[safeKey] = cleanSingle(String(v), 200);
  }

  const exceptionContainer = asRecord(raw.exception);
  const exceptionValues = Array.isArray(exceptionContainer?.values)
    ? exceptionContainer.values.map(asRecord).filter((v): v is Record<string, unknown> => v !== null)
    : [];
  const primaryException = exceptionValues[exceptionValues.length - 1] ?? null;
  const mechanism = asRecord(primaryException?.mechanism);
  const mechanismType = typeof mechanism?.type === "string" ? mechanism.type : undefined;
  const handled = typeof mechanism?.handled === "boolean"
    ? mechanism.handled
    : (options.hasMinidump ? false : false);

  let errorName = cleanSingle(primaryException?.type, 200);
  let message = cleanSingle(primaryException?.value, 4000);
  if (!message) {
    const logentry = asRecord(raw.logentry);
    const msgField = raw.message;
    if (typeof msgField === "string") message = cleanSingle(msgField, 4000);
    else if (asRecord(msgField)?.formatted) message = cleanSingle(asRecord(msgField)?.formatted, 4000);
    else if (asRecord(msgField)?.message) message = cleanSingle(asRecord(msgField)?.message, 4000);
    else if (logentry?.formatted) message = cleanSingle(logentry.formatted, 4000);
    else if (logentry?.message) message = cleanSingle(logentry.message, 4000);
  }
  if (!errorName) {
    errorName = options.hasMinidump ? "NativeCrash" : "Error";
  }
  if (!message) {
    message = errorName;
  }

  const primaryStacktrace = asRecord(primaryException?.stacktrace) ?? asRecord(raw.stacktrace);
  let parsedFramesResult = parseSentryFrames(primaryStacktrace?.frames, engine);
  let frames = parsedFramesResult.frames;
  let hasUnsymbolicatedNative = parsedFramesResult.hasUnsymbolicatedNative;

  const threadsContainer = asRecord(raw.threads);
  const rawThreads = Array.isArray(threadsContainer?.values)
    ? threadsContainer.values.map(asRecord).filter((v): v is Record<string, unknown> => v !== null)
    : [];
  const threads: EventThreadRecord[] = [];
  for (const thread of rawThreads.slice(0, 32)) {
    const tStack = asRecord(thread.stacktrace);
    const tParsed = parseSentryFrames(tStack?.frames, engine);
    if (tParsed.hasUnsymbolicatedNative) hasUnsymbolicatedNative = true;
    const rawRegisters = asRecord(tStack?.registers);
    let registers: Record<string, string> | undefined;
    if (rawRegisters) {
      const cleanedRegs: Record<string, string> = {};
      for (const [regKey, regVal] of Object.entries(rawRegisters).slice(0, 64)) {
        if (typeof regVal === "string" || typeof regVal === "number") {
          cleanedRegs[cleanSingle(regKey, 32)] = cleanSingle(String(regVal), 64);
        }
      }
      if (Object.keys(cleanedRegs).length > 0) registers = cleanedRegs;
    }
    threads.push({
      ...(typeof thread.id === "string" || typeof thread.id === "number" ? { id: thread.id } : {}),
      ...(typeof thread.name === "string" ? { name: cleanSingle(thread.name, 100) } : {}),
      ...(typeof thread.crashed === "boolean" ? { crashed: thread.crashed } : {}),
      ...(typeof thread.current === "boolean" ? { current: thread.current } : {}),
      ...(registers ? { registers } : {}),
      frames: tParsed.frames,
    });
    if (frames.length === 0 && (thread.crashed || thread.current) && tParsed.frames.length > 0) {
      frames = tParsed.frames;
    }
  }

  const extra = asRecord(raw.extra);
  let stack = "";
  if (typeof extra?._clipRawStack === "string" && extra._clipRawStack.trim()) {
    stack = scrubPiiText(extra._clipRawStack).slice(0, 16000);
    if (frames.length === 0) {
      frames = parseStackFrames(stack, errorName, message);
    }
  } else if (frames.length > 0) {
    stack = formatFramesAsStack(errorName, message, frames);
  }

  const debugMeta = asRecord(raw.debug_meta);
  const rawDebugMetaImages = Array.isArray(debugMeta?.images)
    ? debugMeta.images.map(asRecord).filter((v): v is Record<string, unknown> => v !== null).slice(0, 250)
    : [];
  const debugIdByFilename = new Map<string, string>();
  const missingDebugIdsSet = new Set<string>();
  const debugMetaImages: Array<Record<string, unknown>> = [];
  for (const img of rawDebugMetaImages) {
    const debugId = typeof img.debug_id === "string" ? img.debug_id.trim() : "";
    const codeFile = typeof img.code_file === "string" ? img.code_file.trim() : "";
    const imgType = typeof img.type === "string" ? img.type.toLowerCase() : "";
    if (debugId && codeFile) {
      const safeCodeFile = normalizeFrameFilePath(codeFile);
      debugIdByFilename.set(safeCodeFile, debugId);
      const basename = safeCodeFile.replaceAll("\\", "/").split("/").pop();
      if (basename) debugIdByFilename.set(basename, debugId);
    }
    if (debugId && (hasUnsymbolicatedNative || options.hasMinidump) && imgType !== "sourcemap") {
      missingDebugIdsSet.add(debugId);
    }
    debugMetaImages.push(sanitizeStructuredRecord(img));
  }

  const osCtx = asRecord(contexts.os);
  const gpuCtx = asRecord(contexts.gpu);
  const runtimeCtx = asRecord(contexts.runtime);
  const browserCtx = asRecord(contexts.browser);
  const deviceCtx = asRecord(contexts.device);
  const engineCtx = asRecord(contexts[engine]);

  const osName = cleanSingle(osCtx?.name ?? tags["os.name"] ?? "", 100);
  const osVersion = cleanSingle(osCtx?.version ?? osCtx?.build ?? "", 100);
  const gpuName = cleanSingle(gpuCtx?.name ?? gpuCtx?.vendor_name ?? tags["gpu.name"] ?? "", 150);
  const platform = cleanSingle(
    osName
      || (typeof deviceCtx?.family === "string" ? deviceCtx.family : "")
      || (typeof raw.platform === "string" ? raw.platform : ""),
    100,
  );
  const userAgent = cleanSingle(
    (asRecord(raw.request)?.headers as Record<string, unknown> | undefined)?.["User-Agent"]
      ?? (typeof browserCtx?.name === "string" ? `${browserCtx.name} ${browserCtx.version ?? ""}`.trim() : "")
      ?? options.fallbackUserAgent
      ?? "",
    300,
  );

  const gameVersion = cleanSingle(raw.release ?? tags.release ?? "", 100);
  const environment = cleanSingle(raw.environment ?? tags.environment ?? "production", 64) || "production";
  const godotEngineCtx = asRecord(contexts.godot_engine);
  const godotCtx = asRecord(contexts.godot);
  const engineVersion = cleanSingle(
    engineCtx?.engineVersion
      ?? engineCtx?.version
      ?? godotEngineCtx?.version
      ?? godotEngineCtx?.engine_version
      ?? godotCtx?.version
      ?? godotCtx?.engine_version
      ?? runtimeCtx?.version
      ?? tags.engineVersion
      ?? "",
    100,
  );

  const level = options.hasMinidump ? "fatal" : normalizeLevel(raw.level);
  const userRec = asRecord(raw.user);
  const reporterId = cleanSingle(userRec?.id ?? userRec?.username ?? "", 128) || undefined;
  const occurredAt = parseTimestampMs(raw.timestamp, receivedAt);

  const customFingerprint = Array.isArray(raw.fingerprint)
    ? raw.fingerprint
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim().slice(0, 200))
        .slice(0, 10)
    : undefined;

  const fullBreadcrumbs = parseSentryBreadcrumbs(raw.breadcrumbs, occurredAt);
  const breadcrumbs = sanitizeBreadcrumbs(fullBreadcrumbs.slice(-MAX_BREADCRUMBS));
  const context = extractFlatEngineContext(engine, contexts, tags, raw);

  const crashCategory = classifyCrashCategory({
    engine,
    errorName,
    message,
    frames,
    hasMinidump: Boolean(options.hasMinidump),
    mechanismType,
  });

  const symbolicationStatus: SymbolicationStatus = (hasUnsymbolicatedNative || options.hasMinidump)
    ? "pending"
    : "not_needed";

  const externalRevision = typeof extra?._clipExternalRevision === "number" && Number.isInteger(extra._clipExternalRevision) && extra._clipExternalRevision > 0
    ? Math.min(extra._clipExternalRevision, 1_000_000)
    : 1;
  const occurrences = typeof extra?._clipOccurrences === "number" && Number.isInteger(extra._clipOccurrences) && extra._clipOccurrences > 0
    ? Math.min(extra._clipOccurrences, 1_000_000)
    : 1;

  return {
    eventId,
    externalId,
    externalRevision,
    occurrences,
    engine,
    engineVersion,
    gameVersion,
    environment,
    level,
    handled,
    errorName,
    message,
    stack,
    frames,
    threads,
    context,
    breadcrumbs,
    fullBreadcrumbs,
    tags,
    contexts,
    customContexts,
    debugMetaImages,
    debugIdByFilename,
    missingDebugIds: [...missingDebugIdsSet],
    symbolicationStatus,
    crashCategory,
    osName,
    osVersion,
    gpuName,
    platform,
    userAgent,
    reporterId,
    occurredAt,
    customFingerprint: customFingerprint && customFingerprint.length > 0 ? customFingerprint : undefined,
    hasMinidump: Boolean(options.hasMinidump),
  };
}

export function normalizeSentryFeedbackPayload(
  raw: Record<string, unknown>,
  options: {
    envelopeHeader?: SentryEnvelopeHeader;
    receivedAt?: number;
    inheritEnvelopeEventId?: boolean;
  } = {},
): NormalizedSentryFeedback | null {
  const receivedAt = options.receivedAt ?? Date.now();
  const feedbackId = crypto.randomUUID();
  const inheritHeaderId = options.inheritEnvelopeEventId !== false;
  const rawEventId = typeof raw.event_id === "string" && raw.event_id.trim()
    ? raw.event_id
    : (inheritHeaderId && typeof options.envelopeHeader?.event_id === "string" ? options.envelopeHeader.event_id : "");
  const externalId = normalizeSentryExternalId(rawEventId, feedbackId);

  const rawContexts = asRecord(raw.contexts) ?? {};
  const feedbackCtx = asRecord(rawContexts.feedback);
  const sanitizedContexts = sanitizeStructuredRecord(rawContexts);
  const contexts: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sanitizedContexts)) {
    if (!k || FORBIDDEN_OBJ_KEYS.has(k) || k.toLowerCase() === "feedback") continue;
    contexts[k] = v;
  }

  const rawTags = asRecord(raw.tags) ?? {};
  const tags: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawTags)) {
    if (Object.keys(tags).length >= 50) break;
    if (v === null || v === undefined) continue;
    const safeKey = k.replace(/[\r\n\u0000]+/gu, "").trim().slice(0, 64);
    if (!safeKey || FORBIDDEN_OBJ_KEYS.has(safeKey)) continue;
    tags[safeKey] = cleanSingle(String(v), 200);
  }

  let rawMessage = "";
  if (typeof feedbackCtx?.message === "string") {
    rawMessage = feedbackCtx.message;
  } else if (typeof raw.message === "string") {
    rawMessage = raw.message;
  } else {
    const msgRec = asRecord(raw.message);
    const logentryRec = asRecord(raw.logentry);
    const candidate = msgRec?.formatted ?? msgRec?.message ?? logentryRec?.formatted ?? logentryRec?.message;
    if (typeof candidate === "string") rawMessage = candidate;
  }
  const message = scrubPiiText(rawMessage.replaceAll("\r\n", "\n").replace(/\r/gu, "\n").replace(/\u0000/gu, ""))
    .trim()
    .slice(0, MAX_FEEDBACK_MESSAGE_LENGTH);
  if (!message) return null;

  const userRec = asRecord(raw.user);
  const contactName = cleanSingle(feedbackCtx?.name ?? userRec?.name ?? userRec?.username ?? "", 120);
  const rawEmail = feedbackCtx?.contact_email ?? feedbackCtx?.email ?? userRec?.email ?? "";
  let contactEmail = "";
  if (typeof rawEmail === "string") {
    const emailCandidate = rawEmail.replace(/[\r\n\u0000]+/gu, "").trim();
    if (emailCandidate.length > 0 && emailCandidate.length <= 254 && /^[^\s@<>]{1,64}@[^\s@<>]{1,189}$/u.test(emailCandidate)) {
      contactEmail = emailCandidate;
    }
  }

  let associatedEventId: string | null = null;
  const rawAssoc = feedbackCtx?.associated_event_id ?? raw.associated_event_id;
  if (typeof rawAssoc === "string" && rawAssoc.trim()) {
    const trimmedAssoc = rawAssoc.trim();
    const cleanHex = trimmedAssoc.replaceAll("-", "").toLowerCase();
    if (/^[a-f0-9]{32}$/u.test(cleanHex)) {
      associatedEventId = cleanHex;
    } else if (/^[A-Za-z0-9_.-]{8,128}$/u.test(trimmedAssoc)) {
      associatedEventId = trimmedAssoc;
    }
  }

  const engine = inferEngineFromSentryEvent(raw, options.envelopeHeader);
  const gameVersion = cleanSingle(raw.release ?? tags.release ?? "", 100);
  const environment = cleanSingle(raw.environment ?? tags.environment ?? "production", 64) || "production";
  const occurredAt = parseTimestampMs(raw.timestamp, receivedAt);

  return {
    feedbackId,
    externalId,
    associatedEventId,
    message,
    contactName,
    contactEmail,
    gameVersion,
    environment,
    engine,
    contexts,
    tags,
    occurredAt,
  };
}

export function parseSentrySessionItem(payload: Uint8Array): SessionReleaseDelta | null {
  let raw: Record<string, unknown> | null;
  try {
    raw = asRecord(JSON.parse(textDecoder.decode(payload)));
  } catch {
    return null;
  }
  if (!raw) return null;
  const attrs = asRecord(raw.attrs);
  const version = cleanSingle(attrs?.release ?? raw.release ?? "", 100);
  if (!version) return null;
  const environment = cleanSingle(attrs?.environment ?? raw.environment ?? "production", 64) || "production";
  const sid = typeof raw.sid === "string" ? cleanSingle(raw.sid, 128) : "";
  const status = typeof raw.status === "string" ? raw.status.toLowerCase() : "ok";
  const init = raw.init === true;
  const errors = typeof raw.errors === "number" && Number.isFinite(raw.errors) ? raw.errors : 0;

  const isCrashed = status === "crashed";
  const isAbnormal = status === "abnormal";
  const isErrored = status === "errored" || (!isCrashed && !isAbnormal && errors > 0);

  return {
    ...(sid ? { sid } : {}),
    version,
    environment,
    totalDelta: init ? 1 : 0,
    crashedDelta: isCrashed ? 1 : 0,
    erroredDelta: isErrored ? 1 : 0,
    abnormalDelta: isAbnormal ? 1 : 0,
  };
}

const MAX_SESSION_AGGREGATES = 100;
const MAX_SESSION_COUNT_PER_AGGREGATE = 10_000;

function clampSessionCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.trunc(value), MAX_SESSION_COUNT_PER_AGGREGATE);
}

export function parseSentrySessionsAggregateItem(payload: Uint8Array): SessionReleaseDelta | null {
  let raw: Record<string, unknown> | null;
  try {
    raw = asRecord(JSON.parse(textDecoder.decode(payload)));
  } catch {
    return null;
  }
  if (!raw) return null;
  const attrs = asRecord(raw.attrs);
  const version = cleanSingle(attrs?.release ?? "", 100);
  if (!version) return null;
  const environment = cleanSingle(attrs?.environment ?? "production", 64) || "production";
  const aggregates = Array.isArray(raw.aggregates) ? raw.aggregates.slice(0, MAX_SESSION_AGGREGATES) : [];

  let totalDelta = 0;
  let crashedDelta = 0;
  let erroredDelta = 0;
  let abnormalDelta = 0;

  for (const item of aggregates) {
    const rec = asRecord(item);
    if (!rec) continue;
    const exited = clampSessionCount(rec.exited);
    const errored = clampSessionCount(rec.errored);
    const crashed = clampSessionCount(rec.crashed);
    const abnormal = clampSessionCount(rec.abnormal);
    totalDelta += exited + errored + crashed + abnormal;
    crashedDelta += crashed;
    erroredDelta += errored;
    abnormalDelta += abnormal;
  }
  if (totalDelta === 0 && crashedDelta === 0 && erroredDelta === 0 && abnormalDelta === 0) return null;
  return { version, environment, totalDelta, crashedDelta, erroredDelta, abnormalDelta };
}

function extractXmlTag(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "iu");
  const m = re.exec(xml);
  if (!m?.[1]) return "";
  return m[1]
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&")
    .trim();
}

export type ParsedUnrealReport = {
  errorMessage: string;
  callStack: string;
  engineVersion: string;
  buildVersion: string;
  platformName: string;
  gpuBrand: string;
  embeddedMinidump: Uint8Array | null;
};

export function parseUnrealCrashReport(bytes: Uint8Array): ParsedUnrealReport | null {
  if (bytes.byteLength === 0 || bytes.byteLength > UNREAL_REPORT_MAX_BYTES) return null;
  const xmlSlice = bytes.subarray(0, Math.min(bytes.byteLength, UNREAL_XML_MAX_BYTES));
  const decoded = textDecoder.decode(xmlSlice);
  const startIdx = decoded.indexOf("<FGenericCrashContext>");
  const endIdx = decoded.indexOf("</FGenericCrashContext>");

  let embeddedMinidump: Uint8Array | null = null;
  for (let i = 0; i + 4 <= bytes.byteLength; i += 1) {
    if (bytes[i] === 0x4d && bytes[i + 1] === 0x44 && bytes[i + 2] === 0x4d && bytes[i + 3] === 0x50) {
      const remaining = bytes.byteLength - i;
      if (remaining >= 32 && remaining <= MINIDUMP_MAX_BYTES) {
        embeddedMinidump = bytes.subarray(i);
      }
      break;
    }
  }

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    if (!embeddedMinidump) return null;
    return {
      errorMessage: "Unreal Engine Crash Report",
      callStack: "",
      engineVersion: "",
      buildVersion: "",
      platformName: "",
      gpuBrand: "",
      embeddedMinidump,
    };
  }

  const xml = decoded.slice(startIdx, endIdx + "</FGenericCrashContext>".length);
  return {
    errorMessage: cleanSingle(extractXmlTag(xml, "ErrorMessage") || "Unreal Engine Fatal Error", 4000),
    callStack: scrubPiiText(extractXmlTag(xml, "PCallStack")).slice(0, 16000),
    engineVersion: cleanSingle(extractXmlTag(xml, "EngineVersion"), 100),
    buildVersion: cleanSingle(extractXmlTag(xml, "BuildVersion"), 100),
    platformName: cleanSingle(extractXmlTag(xml, "PlatformName") || extractXmlTag(xml, "PlatformFullName"), 100),
    gpuBrand: cleanSingle(extractXmlTag(xml, "PrimaryGPUBrand"), 150),
    embeddedMinidump,
  };
}

const TEXT_ATTACHMENT_EXT_RE = /\.(?:log|txt|json|xml|cfg|ini|csv|md|yaml|yml)$/iu;

export function sanitizeMimeContentType(raw: unknown): string {
  if (typeof raw !== "string") return "application/octet-stream";
  const base = raw.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!base || !BASE_MIME_RE.test(base)) return "application/octet-stream";
  return base;
}

export function sanitizeAttachmentFilename(raw: string | undefined, fallbackIndex: number): string {
  const base = (raw ?? `attachment-${fallbackIndex}.bin`)
    .replaceAll("\\", "/")
    .split("/")
    .pop() ?? `attachment-${fallbackIndex}.bin`;
  const cleaned = base.replace(/[^A-Za-z0-9._-]/gu, "_").replace(/^\.+/u, "").slice(0, 120);
  return cleaned || `attachment-${fallbackIndex}.bin`;
}

export function scrubAttachmentPayload(
  payload: Uint8Array,
  filename: string,
  contentType: string,
): { bytes: Uint8Array; sanitized: boolean } {
  const ct = contentType.toLowerCase();
  const isText = ct.startsWith("text/")
    || ct.includes("json")
    || ct.includes("xml")
    || TEXT_ATTACHMENT_EXT_RE.test(filename);
  if (!isText) {
    return { bytes: payload, sanitized: false };
  }
  const scrubbed = scrubPiiText(textDecoder.decode(payload));
  return { bytes: textEncoder.encode(scrubbed), sanitized: true };
}

function mergeEventRecord(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(source)) {
    if (!k || FORBIDDEN_OBJ_KEYS.has(k)) continue;
    if ((k === "tags" || k === "contexts" || k === "extra" || k === "user") && asRecord(v) && asRecord(target[k])) {
      target[k] = { ...(target[k] as Record<string, unknown>), ...(v as Record<string, unknown>) };
    } else {
      target[k] = v;
    }
  }
}

function setNestedBracketField(target: Record<string, unknown>, bracketSpec: string, value: string): void {
  const keys: string[] = [];
  const bracketRe = /\[([^\]]*)\]/gu;
  let match: RegExpExecArray | null;
  while ((match = bracketRe.exec(bracketSpec)) !== null) {
    const segment = (match[1] ?? "").trim();
    if (!segment || FORBIDDEN_OBJ_KEYS.has(segment)) return;
    keys.push(segment.slice(0, 64));
    if (keys.length > 4) return;
  }
  if (keys.length === 0) return;

  let cursor: Record<string, unknown> = target;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const key = keys[i]!;
    const existing = asRecord(cursor[key]);
    if (existing) {
      cursor = existing;
    } else {
      const next: Record<string, unknown> = {};
      cursor[key] = next;
      cursor = next;
    }
  }
  cursor[keys[keys.length - 1]!] = value;
}

function startsWithJsonByte(bytes: Uint8Array, expected: number[]): boolean {
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const b = bytes[i]!;
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    return expected.includes(b);
  }
  return false;
}

function decodeMinidumpEventPart(bytes: Uint8Array): Record<string, unknown> | null {
  if (bytes.byteLength === 0) return null;
  if (startsWithJsonByte(bytes, [0x7b])) {
    try {
      return asRecord(JSON.parse(textDecoder.decode(bytes)));
    } catch {
      return null;
    }
  }
  try {
    return asRecord(decodeMsgpackValue(bytes));
  } catch {
    return null;
  }
}

function collectBreadcrumbRecords(value: unknown, out: Record<string, unknown>[]): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      const rec = asRecord(item);
      if (rec) out.push(rec);
    }
    return;
  }
  const rec = asRecord(value);
  if (!rec) return;
  if (Array.isArray(rec.values)) {
    for (const item of rec.values) {
      const entry = asRecord(item);
      if (entry) out.push(entry);
    }
    return;
  }
  out.push(rec);
}

function decodeMinidumpBreadcrumbsPart(bytes: Uint8Array): Record<string, unknown>[] {
  if (bytes.byteLength === 0) return [];
  const out: Record<string, unknown>[] = [];
  if (startsWithJsonByte(bytes, [0x7b, 0x5b])) {
    const text = textDecoder.decode(bytes);
    try {
      collectBreadcrumbRecords(JSON.parse(text), out);
      return out;
    } catch {
      for (const line of text.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          collectBreadcrumbRecords(JSON.parse(trimmed), out);
        } catch {
        }
      }
      return out;
    }
  }
  for (const entry of decodeMsgpackSequence(bytes, MAX_R2_BREADCRUMBS * 2)) {
    collectBreadcrumbRecords(entry, out);
  }
  return out;
}

export async function parseCrashpadMinidumpRequestToEnvelope(
  bytes: Uint8Array,
  contentType: string,
): Promise<{ envelopeBytes: Uint8Array; eventId: string }> {
  const baseCt = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (baseCt !== "multipart/form-data") {
    throw new ApiError(415, "MULTIPART_REQUIRED", "Content-Type: multipart/form-data で送ってください。");
  }

  let formData: FormData;
  try {
    const req = new Request("https://clip.internal/minidump", {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: bytes as BodyInit,
    });
    formData = await req.formData();
  } catch {
    throw new ApiError(400, "INVALID_MULTIPART", "multipart/form-data の解析に失敗しました。");
  }

  const baseEvent: Record<string, unknown> = {};
  const breadcrumbParts: Record<string, unknown>[] = [];
  let minidumpBytes: Uint8Array | null = null;
  let minidumpFilename = "crash.dmp";
  const attachments: Array<{ filename: string; contentType: string; payload: Uint8Array }> = [];
  let attachmentTotalBytes = 0;
  let sentryBracketTotalBytes = 0;
  const extraAnnotations: Record<string, string> = {};
  let partCount = 0;

  for (const [key, value] of formData.entries()) {
    partCount += 1;
    if (partCount > 64) break;

    const isBlob = typeof value !== "string";
    if (key === "upload_file_minidump") {
      if (!isBlob) {
        throw new ApiError(400, "INVALID_MINIDUMP", "upload_file_minidump はバイナリファイルで送ってください。");
      }
      if (value.size > MINIDUMP_MAX_BYTES) {
        throw new ApiError(413, "MINIDUMP_TOO_LARGE", "minidump が 20MiB の上限を超えています。");
      }
      const partBytes = new Uint8Array(await value.arrayBuffer());
      if (!isMinidumpBytes(partBytes)) {
        throw new ApiError(400, "INVALID_MINIDUMP", "有効な MDMP ヘッダーの minidump ではありません。");
      }
      minidumpBytes = partBytes;
      minidumpFilename = sanitizeAttachmentFilename(value.name || "crash.dmp", 1);
      continue;
    }

    if (key === "__sentry-event") {
      if ((isBlob ? value.size : value.length) > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", "__sentry-event が 1MiB の上限を超えています。");
      }
      const partBytes = isBlob ? new Uint8Array(await value.arrayBuffer()) : textEncoder.encode(value);
      if (partBytes.byteLength > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", "__sentry-event が 1MiB の上限を超えています。");
      }
      const decoded = decodeMinidumpEventPart(partBytes);
      if (decoded) mergeEventRecord(baseEvent, decoded);
      continue;
    }

    if (key === "__sentry-breadcrumb1" || key === "__sentry-breadcrumb2") {
      if ((isBlob ? value.size : value.length) > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", `${key} が 1MiB の上限を超えています。`);
      }
      const partBytes = isBlob ? new Uint8Array(await value.arrayBuffer()) : textEncoder.encode(value);
      if (partBytes.byteLength > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", `${key} が 1MiB の上限を超えています。`);
      }
      breadcrumbParts.push(...decodeMinidumpBreadcrumbsPart(partBytes));
      continue;
    }

    if (key === "sentry") {
      if ((isBlob ? value.size : value.length) > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", "sentry パートが 1MiB の上限を超えています。");
      }
      if (!isBlob && textEncoder.encode(value).byteLength > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", "sentry パートが 1MiB の上限を超えています。");
      }
      const text = isBlob ? await value.text() : value;
      try {
        const parsed = asRecord(JSON.parse(text));
        if (parsed) mergeEventRecord(baseEvent, parsed);
      } catch {
      }
      continue;
    }

    if (key.startsWith("sentry[") && !isBlob) {
      if (value.length > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", "sentry[...] フィールドが 1MiB の上限を超えています。");
      }
      const valueBytes = textEncoder.encode(value).byteLength;
      if (valueBytes > EVENT_ITEM_MAX_BYTES || sentryBracketTotalBytes + valueBytes > EVENT_ITEM_MAX_BYTES) {
        throw new ApiError(413, "EVENT_TOO_LARGE", "sentry[...] フィールドが 1MiB の上限を超えています。");
      }
      sentryBracketTotalBytes += valueBytes;
      setNestedBracketField(baseEvent, key.slice("sentry".length), value);
      continue;
    }

    if (isBlob) {
      if (value.size === 0 || value.size > ATTACHMENT_FILE_MAX_BYTES) continue;
      if (attachmentTotalBytes + value.size > ATTACHMENT_TOTAL_MAX_BYTES) continue;
      const payload = new Uint8Array(await value.arrayBuffer());
      attachmentTotalBytes += payload.byteLength;
      attachments.push({
        filename: sanitizeAttachmentFilename(value.name || key, attachments.length + 1),
        contentType: sanitizeMimeContentType(value.type || "application/octet-stream"),
        payload,
      });
      continue;
    }

    if (Object.keys(extraAnnotations).length < 30 && key && !FORBIDDEN_OBJ_KEYS.has(key)) {
      extraAnnotations[key.slice(0, 64)] = value.slice(0, 500);
    }
  }

  if (!minidumpBytes) {
    throw new ApiError(400, "MINIDUMP_REQUIRED", "有効な upload_file_minidump が必要です。");
  }

  if (Object.keys(extraAnnotations).length > 0) {
    const existingExtra = asRecord(baseEvent.extra) ?? {};
    baseEvent.extra = { ...extraAnnotations, ...existingExtra };
    if (typeof baseEvent.release !== "string" && typeof extraAnnotations.ver === "string" && extraAnnotations.ver.trim()) {
      baseEvent.release = extraAnnotations.ver.trim().slice(0, 100);
    }
  }

  const combinedBreadcrumbs: Record<string, unknown>[] = [];
  collectBreadcrumbRecords(baseEvent.breadcrumbs, combinedBreadcrumbs);
  combinedBreadcrumbs.push(...breadcrumbParts);
  if (combinedBreadcrumbs.length > 0) {
    combinedBreadcrumbs.sort((a, b) => parseTimestampMs(a.timestamp ?? a.t, 0) - parseTimestampMs(b.timestamp ?? b.t, 0));
    baseEvent.breadcrumbs = { values: combinedBreadcrumbs.slice(-MAX_R2_BREADCRUMBS) };
  }

  const eventId = normalizeSentryExternalId(baseEvent.event_id, crypto.randomUUID());
  baseEvent.event_id = eventId;
  if (!baseEvent.exception && !baseEvent.message && !baseEvent.logentry) {
    baseEvent.message = "Minidump crash report received (pending symbolication)";
  }

  const eventBytes = textEncoder.encode(JSON.stringify(baseEvent));
  if (eventBytes.byteLength > EVENT_ITEM_MAX_BYTES) {
    throw new ApiError(413, "EVENT_TOO_LARGE", "統合後の event アイテムが 1MiB の上限を超えています。");
  }

  const sdkRec = asRecord(baseEvent.sdk);
  const envHeader: SentryEnvelopeHeader = {
    event_id: eventId,
    ...(sdkRec
      ? {
          sdk: {
            ...(typeof sdkRec.name === "string" ? { name: sdkRec.name } : {}),
            ...(typeof sdkRec.version === "string" ? { version: sdkRec.version } : {}),
          },
        }
      : {}),
  };

  const items: Array<{ header: SentryEnvelopeItemHeader; payload: Uint8Array }> = [
    { header: { type: "event", content_type: "application/json" }, payload: eventBytes },
    {
      header: {
        type: "attachment",
        attachment_type: "event.minidump",
        filename: minidumpFilename,
        content_type: "application/octet-stream",
      },
      payload: minidumpBytes,
    },
    ...attachments.map((att) => ({
      header: {
        type: "attachment",
        filename: att.filename,
        content_type: att.contentType,
      },
      payload: att.payload,
    })),
  ];

  return {
    envelopeBytes: buildSentryEnvelopeBytes(envHeader, items),
    eventId,
  };
}
