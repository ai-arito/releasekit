import { clipTelemetry } from "../../clip-telemetry";

export const GA_MEASUREMENT_ID = "";
export const CLIP_DSN = "";
export const CLIP_TELEMETRY = clipTelemetry(CLIP_DSN);
export const TRACKING_ORIGIN: string = "";

const SENSITIVE_QUERY_KEYS = new Set(["token", "code", "state", "invitation", "sentry_key"]);
const SENSITIVE_HEADER_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-sentry-auth",
]);
const BREADCRUMB_URL_KEYS = new Set([
  "url",
  "from",
  "to",
  "previous",
  "referer",
  "referrer",
  "location",
  "http.url",
  "url.full",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function hasSensitiveQueryParam(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.trim().toLowerCase())) return true;
  }
  return false;
}

export function redactSensitivePath(pathname: string): string {
  return pathname
    .replace(/\/invite\/(?!pending(?:\/|$))[^/]+/giu, "/invite/[redacted]")
    .replace(/\/api\/v1\/invitations\/(?!pending(?:\/|$))[^/]+/giu, "/api/v1/invitations/[redacted]");
}

export function redactSensitiveText(value: string): string {
  return value
    .replace(/\/invite\/(?!pending(?:\/|$|[?#\s"'`<>]))[^/?#\s"'`<>]+/giu, "/invite/[redacted]")
    .replace(/\/api\/v1\/invitations\/(?!pending(?:\/|$|[?#\s"'`<>]))[^/?#\s"'`<>]+/giu, "/api/v1/invitations/[redacted]")
    .replace(/([?&#](?:token|code|state|invitation|sentry_key)=)[^&#\s"'`<>]*/giu, "$1[redacted]");
}

export function redactSensitiveQueryString(query: string): string {
  if (!query) return query;
  const hasLeadingQuestion = query.startsWith("?");
  const raw = hasLeadingQuestion ? query.slice(1) : query;
  if (!raw) return query;
  const parts = raw.split("&").map((segment) => {
    if (!segment) return segment;
    const eq = segment.indexOf("=");
    const rawKey = eq === -1 ? segment : segment.slice(0, eq);
    const decodedKey = decodeQueryPartOrRaw(rawKey);
    if (SENSITIVE_QUERY_KEYS.has(decodedKey.trim().toLowerCase())) {
      return `${rawKey}=[redacted]`;
    }
    if (eq === -1) return segment;
    const rawVal = segment.slice(eq + 1);
    let decodedVal = rawVal;
    try {
      decodedVal = decodeURIComponent(rawVal.replaceAll("+", " "));
    } catch {
      return `${rawKey}=${redactSensitiveText(rawVal)}`;
    }
    const redacted = redactSensitiveText(decodedVal);
    if (redacted === decodedVal) return segment;
    return `${rawKey}=${encodeURIComponent(redacted)}`;
  });
  return `${hasLeadingQuestion ? "?" : ""}${parts.join("&")}`;
}

function decodeQueryPartOrRaw(raw: string): string {
  try {
    return decodeURIComponent(raw.replaceAll("+", " "));
  } catch {
    return raw;
  }
}

function tryParseHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function redactSensitiveUrl(raw: string): string {
  if (!raw) return raw;
  const url = tryParseHttpUrl(raw);
  if (url) {
    return `${url.origin}${redactSensitivePath(url.pathname)}${redactSensitiveQueryString(url.search)}${redactSensitiveText(url.hash)}`;
  }
  const hashIndex = raw.indexOf("#");
  const beforeHash = hashIndex === -1 ? raw : raw.slice(0, hashIndex);
  const hashPart = hashIndex === -1 ? "" : redactSensitiveText(raw.slice(hashIndex));
  const queryIndex = beforeHash.indexOf("?");
  const pathPart = queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex);
  const queryPart = queryIndex === -1 ? "" : redactSensitiveQueryString(beforeHash.slice(queryIndex));
  return `${redactSensitivePath(pathPart)}${queryPart}${hashPart}`;
}

export type SanitizableBreadcrumb = {
  message?: string;
  data?: { [key: string]: unknown };
};

function sanitizeRecordStrings(record: Record<string, unknown>, depth = 0): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const lower = key.toLowerCase();
    if (lower === "http.request.body.data" || lower === "http.response.body.data") {
      continue;
    }
    if (typeof value === "string") {
      if (SENSITIVE_HEADER_KEYS.has(lower)) {
        sanitized[key] = "[redacted]";
      } else if (lower === "url.query") {
        sanitized[key] = redactSensitiveQueryString(value);
      } else if (BREADCRUMB_URL_KEYS.has(lower) || lower === "href") {
        sanitized[key] = redactSensitiveUrl(value);
      } else {
        sanitized[key] = redactSensitiveText(value);
      }
    } else if (Array.isArray(value)) {
      sanitized[key] = value.map((item) => {
        if (typeof item === "string") return redactSensitiveText(item);
        if (depth < 3 && isRecord(item)) return sanitizeRecordStrings(item, depth + 1);
        return item;
      });
    } else if (depth < 3 && isRecord(value)) {
      sanitized[key] = sanitizeRecordStrings(value, depth + 1);
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export function sanitizeBreadcrumbData(data: unknown): Record<string, unknown> | undefined {
  return isRecord(data) ? sanitizeRecordStrings(data) : undefined;
}

export function sanitizeReplaySpanData(data: unknown): Record<string, unknown> | undefined {
  if (!isRecord(data) || typeof data.previous !== "string") return undefined;
  return {
    ...data,
    previous: redactSensitiveUrl(data.previous),
  };
}

export function sanitizeSentryBreadcrumb<T extends SanitizableBreadcrumb>(breadcrumb: T): T {
  const data = breadcrumb.data;
  const nextData = isRecord(data) ? sanitizeRecordStrings(data) : data;
  return {
    ...breadcrumb,
    ...(typeof breadcrumb.message === "string" ? { message: redactSensitiveText(breadcrumb.message) } : {}),
    ...(nextData !== undefined ? { data: nextData } : {}),
  };
}

export type SanitizableQueryParams =
  | string
  | { [key: string]: string }
  | Array<[string, string]>;

export type SanitizableStackFrame = {
  filename?: string;
  abs_path?: string;
};

export type SanitizableException = {
  value?: string;
  stacktrace?: {
    frames?: SanitizableStackFrame[];
  };
};

export type SanitizableEvent = {
  message?: string;
  transaction?: string;
  urls?: string[];
  request?: {
    url?: string;
    query_string?: SanitizableQueryParams;
    headers?: { [key: string]: string };
    cookies?: { [key: string]: string };
    data?: unknown;
  };
  exception?: {
    values?: SanitizableException[];
  };
  breadcrumbs?: SanitizableBreadcrumb[];
  tags?: { [key: string]: unknown };
  contexts?: { [key: string]: unknown };
};

function sanitizeQueryParams(queryString: SanitizableQueryParams): SanitizableQueryParams {
  if (typeof queryString === "string") {
    return redactSensitiveQueryString(queryString);
  }
  if (Array.isArray(queryString)) {
    return queryString.map((entry): [string, string] => {
      const key = Array.isArray(entry) && typeof entry[0] === "string" ? entry[0] : "";
      const value = Array.isArray(entry) && typeof entry[1] === "string" ? entry[1] : "";
      return [
        key,
        SENSITIVE_QUERY_KEYS.has(key.trim().toLowerCase()) ? "[redacted]" : redactSensitiveText(value),
      ];
    });
  }
  if (!isRecord(queryString)) {
    return queryString;
  }
  const next: { [key: string]: string } = {};
  for (const [key, value] of Object.entries(queryString)) {
    const text = typeof value === "string" ? value : "";
    next[key] = SENSITIVE_QUERY_KEYS.has(key.trim().toLowerCase())
      ? "[redacted]"
      : redactSensitiveText(text);
  }
  return next;
}

export function sanitizeSentryEvent<T extends SanitizableEvent>(event: T): T {
  const next: T = { ...event };
  if (typeof next.message === "string") {
    next.message = redactSensitiveText(next.message);
  }
  if (typeof next.transaction === "string") {
    next.transaction = redactSensitiveText(next.transaction);
  }
  if (Array.isArray(next.urls)) {
    next.urls = next.urls.map((url) => (typeof url === "string" ? redactSensitiveUrl(url) : url));
  }
  if (next.request) {
    const { data: _data, cookies: _cookies, ...req } = next.request;
    if (typeof req.url === "string") {
      req.url = redactSensitiveUrl(req.url);
    }
    if (req.query_string !== undefined) {
      req.query_string = sanitizeQueryParams(req.query_string);
    }
    if (req.headers) {
      const headers = { ...req.headers };
      for (const [key, value] of Object.entries(headers)) {
        const lower = key.toLowerCase();
        if (SENSITIVE_HEADER_KEYS.has(lower)) {
          delete headers[key];
        } else if ((lower === "referer" || lower === "referrer" || lower === "location") && typeof value === "string") {
          headers[key] = redactSensitiveUrl(value);
        }
      }
      req.headers = headers;
    }
    next.request = req;
  }
  if (next.exception && Array.isArray(next.exception.values)) {
    next.exception = {
      ...next.exception,
      values: next.exception.values.map((exception) => ({
        ...exception,
        ...(typeof exception.value === "string" ? { value: redactSensitiveText(exception.value) } : {}),
        ...(exception.stacktrace && Array.isArray(exception.stacktrace.frames)
          ? {
              stacktrace: {
                ...exception.stacktrace,
                frames: exception.stacktrace.frames.map((frame) => ({
                  ...frame,
                  ...(typeof frame.filename === "string" ? { filename: redactSensitiveUrl(frame.filename) } : {}),
                  ...(typeof frame.abs_path === "string" ? { abs_path: redactSensitiveUrl(frame.abs_path) } : {}),
                })),
              },
            }
          : {}),
      })),
    };
  }
  if (Array.isArray(next.breadcrumbs)) {
    next.breadcrumbs = next.breadcrumbs.map((crumb) => sanitizeSentryBreadcrumb(crumb));
  }
  if (next.tags && typeof next.tags === "object") {
    const tags = { ...next.tags };
    for (const [key, value] of Object.entries(tags)) {
      if (typeof value === "string") {
        tags[key] = key.toLowerCase() === "url" ? redactSensitiveUrl(value) : redactSensitiveText(value);
      }
    }
    next.tags = tags;
  }
  if (isRecord(next.contexts)) {
    let nextContexts = next.contexts;
    if ("trace" in nextContexts && isRecord(nextContexts.trace) && isRecord(nextContexts.trace.data)) {
      nextContexts = {
        ...nextContexts,
        trace: {
          ...nextContexts.trace,
          data: sanitizeRecordStrings(nextContexts.trace.data),
        },
      };
    }
    if ("feedback" in nextContexts && isRecord(nextContexts.feedback) && typeof nextContexts.feedback.url === "string") {
      nextContexts = {
        ...nextContexts,
        feedback: {
          ...nextContexts.feedback,
          url: redactSensitiveUrl(nextContexts.feedback.url),
        },
      };
    }
    next.contexts = nextContexts;
  }
  return next;
}
