export type CircleRole = "owner" | "admin" | "member";
export type CircleIntegrationMode = "user_authorized" | "service_account";
export type EmailChangeState = "pending" | "expired" | "cancelled" | "revertable" | "confirmed" | "reverted" | "restored";

export const SENSITIVE_ACTIONS = [
  "email_change", "account_delete", "passkey_add", "passkey_delete", "identity_link", "identity_unlink", "mcp_authorize",
] as const;
export type SensitiveAction = (typeof SENSITIVE_ACTIONS)[number];

export const EXPLICIT_OVERVIEW_PATH = "/app?from=account";
export function explicitOverviewReturnPath(path: string): string {
  return path === "/app" ? EXPLICIT_OVERVIEW_PATH : path;
}

export const DEFAULT_HOME_SERVICES = ["account", "li1", "banner", "logset", "clip"] as const;
export type DefaultHomeService = (typeof DEFAULT_HOME_SERVICES)[number];
export const DEFAULT_HOME_PATHS = {
  account: "/app",
  li1: "/app/links",
  banner: "/app/banners",
  logset: "/app/changelogs",
  clip: "/app/clip",
} as const satisfies Record<DefaultHomeService, string>;

export function defaultHomePath(service: DefaultHomeService): (typeof DEFAULT_HOME_PATHS)[DefaultHomeService] {
  return DEFAULT_HOME_PATHS[service];
}
