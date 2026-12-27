export function isTransientD1Error(error: unknown): boolean {
  const seen = new Set<Error>();
  let d1 = false;
  let transient = false;
  while (error instanceof Error || typeof error === "string") {
    const message = typeof error === "string" ? error : error.message;
    if (/SQLITE_|constraint failed|syntax error|no such (?:table|column|function)/iu.test(message)) return false;
    d1 ||= message.includes("D1_ERROR:");
    transient ||= /\b(?:D1 DB is overloaded|internal error|Network connection lost|Reset because its code was updated)\b/iu.test(message);
    if (typeof error === "string" || seen.has(error)) break;
    seen.add(error);
    error = error.cause;
  }
  return d1 && transient;
}

export interface RetryTransientD1Options {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export async function retryTransientD1Read<T>(
  read: () => Promise<T>,
  {
    maxRetries = 2,
    baseDelayMs = 100,
    maxDelayMs = 300,
    sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    random = Math.random,
  }: RetryTransientD1Options = {},
): Promise<T> {
  const retries = Math.max(0, Math.min(5, Math.trunc(maxRetries)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (!(attempt < retries) || !isTransientD1Error(error)) throw error;
      const jitter = 0.5 + Math.min(1, Math.max(0, random())) * 0.5;
      await sleep(Math.min(maxDelayMs, Math.round(baseDelayMs * (2 ** attempt) * jitter)));
    }
  }
}

export function transientD1Response(error: unknown, path: string, options: { requestId?: string; mcp?: boolean } = {}): Response | null {
  if (!isTransientD1Error(error)) return null;
  const { requestId } = options;
  console.warn(JSON.stringify({
    message: "transient d1 error", path, requestId,
    error: error instanceof Error ? error.message : String(error),
  }));
  const code = "DATABASE_OVERLOADED";
  return Response.json({
    error: options.mcp ? code : {
      code, message: "現在アクセスが集中しています。しばらくしてからもう一度お試しください。", requestId,
    },
  }, {
    status: 503,
    headers: { "Retry-After": "5", "Cache-Control": "private, no-store", "Cloudflare-CDN-Cache-Control": "no-store" },
  });
}
