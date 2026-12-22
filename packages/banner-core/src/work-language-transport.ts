import { boundedOperation } from "./bounded-operation";
import { OUTER_DEADLINE_MS, RPC_DEADLINE_MS, WireError } from "./work-language-wire";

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
