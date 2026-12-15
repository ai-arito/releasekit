import { boundedOperation } from "./bounded-operation";
import { MAX_BODY_BYTES, OUTER_DEADLINE_MS, RPC_DEADLINE_MS, WireError } from "./work-language-wire";

/** Timers remain authoritative when the Workers clock stops between I/O. */
export class LanguageBudget {
  readonly controller = new AbortController();
  readonly end = Date.now() + OUTER_DEADLINE_MS;
  expired = false;
  private readonly timer = setTimeout(() => this.expire(), OUTER_DEADLINE_MS);

  expire(): void { this.expired = true; this.controller.abort(); }
  remaining(): number { return Math.min(OUTER_DEADLINE_MS, Math.max(0, this.end - Date.now())); }
  check(): void {
    if (this.expired || this.remaining() <= 0) {
      this.expire();
      throw new WireError("TIMEOUT");
    }
  }
  close(): void { clearTimeout(this.timer); }
}

export type LanguageWindow = { signal: AbortSignal; check: () => void; remaining: () => number };

export async function languageRpc<T>(
  budget: LanguageBudget,
  operation: (window: LanguageWindow) => Promise<T>,
): Promise<T> {
  budget.check();
  const end = Math.min(budget.end, Date.now() + RPC_DEADLINE_MS);
  const milliseconds = Math.min(RPC_DEADLINE_MS, Math.max(0, end - Date.now()));
  const controller = new AbortController();
  let expired = false;
  let closed = false;
  let rejectOuter!: (error: WireError) => void;
  const outer = new Promise<never>((_resolve, reject) => { rejectOuter = reject; });
  const abort = () => {
    expired = true;
    controller.abort();
    rejectOuter(new WireError("TIMEOUT"));
  };
  const window: LanguageWindow = {
    signal: controller.signal,
    check: () => {
      budget.check();
      if (expired || closed || Date.now() >= end) {
        expired = true;
        controller.abort();
        throw new WireError("TIMEOUT");
      }
    },
    remaining: () => {
      window.check();
      return Math.max(1, end - Date.now());
    },
  };
  budget.controller.signal.addEventListener("abort", abort, { once: true });
  try {
    const work = operation(window);
    const result = await boundedOperation(Promise.race([work, outer]), milliseconds, () => {
      abort();
      return new WireError("TIMEOUT");
    });
    window.check();
    return result;
  } finally {
    closed = true;
    budget.controller.signal.removeEventListener("abort", abort);
  }
}

export async function withLanguageBudget<T>(operation: (budget: LanguageBudget) => Promise<T>): Promise<T> {
  const budget = new LanguageBudget();
  try {
    const result = await boundedOperation(operation(budget), OUTER_DEADLINE_MS, () => {
      budget.expire();
      return new WireError("TIMEOUT");
    });
    budget.check();
    return result;
  } finally { budget.close(); }
}

export async function readLanguageJson(message: Request | Response, window: LanguageWindow): Promise<unknown> {
  window.check();
  if (message.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json"
    || !message.body) throw new WireError();
  const reader = message.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  window.signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      window.check();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) { cancel(); throw new WireError(); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown; }
    catch { throw new WireError(); }
  } catch (error) {
    if (error instanceof WireError) throw error;
    throw new WireError();
  } finally { window.signal.removeEventListener("abort", cancel); }
}
