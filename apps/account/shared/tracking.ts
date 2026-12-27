import { clipTelemetry } from "../../clip-telemetry";

export const GA_MEASUREMENT_ID = "";
export const CLIP_DSN = "";
export const CLIP_TELEMETRY = clipTelemetry(CLIP_DSN);
export const TRACKING_ORIGIN: string = "";
export * from "../../shared-tracking";

const sensitiveAuthPaths = [
  "/login", "/register", "/authorize", "/integration/authorize", "/account/restore", "/email-change", "/app/account/security",
];

function normalizeRoutePath(pathname: string): string {
  return pathname.toLowerCase().replace(/\/+$/u, "") || "/";
}

export function matchesPathOrSubpath(pathname: string, prefix: string): boolean {
  const path = normalizeRoutePath(pathname);
  const base = normalizeRoutePath(prefix);
  return path === base || path.startsWith(base + "/");
}

export function allowsWasmOnPath(pathname: string): boolean {
  return matchesPathOrSubpath(pathname, "/app") && !matchesPathOrSubpath(pathname, "/app/account/security");
}

export function isSensitiveAuthPath(pathname: string): boolean {
  return sensitiveAuthPaths.some(prefix => matchesPathOrSubpath(pathname, prefix));
}
