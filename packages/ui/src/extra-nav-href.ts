const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;

/** Allows only https: absolute URLs or single-slash relative paths (`/...`). */
export function safeExtraNavHref(href: string): string | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim();
  if (!trimmed || CONTROL_CHAR_PATTERN.test(trimmed)) return null;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

export function isSafeExtraNavHref(href: string): boolean {
  return safeExtraNavHref(href) !== null;
}
