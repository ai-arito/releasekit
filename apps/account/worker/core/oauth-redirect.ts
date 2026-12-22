const desktopSchemes = new Set([
  "vscode:", "vscode-insiders:", "cursor:", "windsurf:", "zed:",
  "openbot:", "claude:", "chatgpt:", "raycast:", "antigravity:",
]);
const reverseDomainScheme = /^[a-z][a-z0-9+-]*(?:\.[a-z0-9+-]+)+:$/u;

export function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function parseRedirectUri(value: string): URL | null {
  if (!value || value !== value.trim() || /[\u0000-\u0020\u007f-\u009f#]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

export function isAllowedWebOAuthRedirectUri(value: string): boolean {
  const url = parseRedirectUri(value);
  if (!url?.hostname) return false;
  if (url.protocol !== "http:") return url.protocol === "https:";

  // URL normalizes noncanonical IPv4 spellings such as 127.0.0.1. before exposing hostname.
  const authority = /^http:\/\/([^/?#]+)/i.exec(value)?.[1];
  const host = authority?.replace(/:\d+$/u, "").toLowerCase();
  return host === url.hostname && isLoopbackHost(url.hostname);
}

export function isAllowedOAuthRedirectUri(value: string): boolean {
  if (/^https?:/iu.test(value)) return isAllowedWebOAuthRedirectUri(value);
  const url = parseRedirectUri(value);
  return url !== null && (desktopSchemes.has(url.protocol) || reverseDomainScheme.test(url.protocol));
}
