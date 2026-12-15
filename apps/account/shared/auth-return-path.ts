import { ACCOUNT_ORIGIN } from "@service-arito/brand";

export function parseAuthReturnPath(value: string): string | null {
  if (!value.startsWith("/") || value.startsWith("//") || value.length > 2048 || /[\\\x00-\x20\x7f]/u.test(value)) return null;
  const url = new URL(value, ACCOUNT_ORIGIN);
  if (url.origin !== ACCOUNT_ORIGIN || url.pathname.startsWith("//")) return null;
  return url.pathname + url.search + url.hash;
}

export function isOutsideAppPath(path: string): boolean {
  const { pathname } = new URL(path, ACCOUNT_ORIGIN);
  return pathname.startsWith("/api/")
    || pathname.startsWith("/oauth/")
    || pathname.startsWith("/integration/v1/")
    || pathname === "/mcp"
    || pathname.startsWith("/mcp/");
}
