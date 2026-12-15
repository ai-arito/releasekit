export type CircleRole = "owner" | "admin" | "member";
export type CircleIntegrationMode = "user_authorized" | "service_account";
export type EmailChangeState = "pending" | "expired" | "cancelled" | "revertable" | "confirmed" | "reverted" | "restored";

export const SENSITIVE_ACTIONS = [
  "email_change", "account_delete", "passkey_add", "passkey_delete", "identity_link", "identity_unlink", "mcp_authorize",
] as const;
export type SensitiveAction = (typeof SENSITIVE_ACTIONS)[number];
