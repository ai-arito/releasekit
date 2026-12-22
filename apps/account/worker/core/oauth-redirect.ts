const unsafeSchemes = new Set(["javascript:", "data:", "vbscript:", "file:", "mailto:", "blob:"]);

export function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export function isAllowedOAuthRedirectUri(value: string): boolean {
  if (!value || /[\u0000-\u001f\u007f-\u009f#]/u.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return !unsafeSchemes.has(url.protocol);
  if (!url.hostname || url.username || url.password) return false;
  if (url.protocol === "https:") return true;

  // URL normalizes noncanonical IPv4 spellings such as 127.0.0.1. before exposing hostname.
  const authority = /^http:\/\/([^/?#]+)/i.exec(value)?.[1];
  const host = authority?.replace(/:\d+$/u, "").toLowerCase();
  return host === url.hostname && isLoopbackHost(url.hostname);
}
