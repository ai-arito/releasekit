const STORAGE_KEY = "clip.sign-in";
export const AUTOMATIC_SIGN_IN_WINDOW_MS = 60_000;
type Stored = { kind: "attempt"; at: number } | { kind: "signed_out" };
export type SignInBlock = "loop" | "signed_out" | "storage";

function read(): Stored | null | undefined {
  try {
    const value = window.sessionStorage.getItem(STORAGE_KEY);
    if (value === null) return null;
    const parsed = JSON.parse(value) as Stored;
    return parsed.kind === "signed_out" || (parsed.kind === "attempt" && typeof parsed.at === "number") ? parsed : null;
  } catch { return undefined; }
}
function write(value: Stored | null): boolean {
  try {
    if (value === null) window.sessionStorage.removeItem(STORAGE_KEY);
    else window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    return true;
  } catch { return false; }
}

export function returnPath(): string {
  const path = window.location.pathname;
  return path === "/app" || path.startsWith("/app/") ? `${path}${window.location.search}` : "/app";
}
export function signInHref(next = returnPath()): string {
  return `/api/v3/auth/start?next=${encodeURIComponent(next)}`;
}

export function automaticSignIn(): "redirecting" | SignInBlock {
  const stored = read();
  if (stored === undefined) return "storage";
  if (stored?.kind === "signed_out") return "signed_out";
  if (stored?.kind === "attempt" && Date.now() - stored.at < AUTOMATIC_SIGN_IN_WINDOW_MS) return "loop";
  if (!write({ kind: "attempt", at: Date.now() })) return "storage";
  window.location.replace(signInHref());
  return "redirecting";
}

export function manualSignIn(): void {
  write({ kind: "attempt", at: Date.now() });
  window.location.assign(signInHref());
}

export function markSignedOut(): void { write({ kind: "signed_out" }); }

export function sessionConfirmed(): void { write(null); }
