import { z } from "zod";
import { SERVICE_ICON_NAMES, SERVICE_IDS } from "../../shared/services";
import type { AccountAuthorization, AccountIdentity, Bindings, SidebarSwitchIcon, SidebarSwitchLink } from "../types";
import { ApiError } from "./http";
import { CROSS_SERVICE_LIMITS } from "@service-arito/brand/contracts";
import { readBoundedJson } from "./contract-http";

const identitySchema = z.object({
  account: z.object({
    id: z.uuid(),
    email: z.email(),
    displayName: z.string().min(1),
    avatarUrl: z.url().nullable(),
    theme: z.enum(["system", "light", "dark"]),
    developerMode: z.boolean().optional().default(false),
  }),
  accountSessionId: z.uuid(),
}).strict();

const SIDEBAR_SWITCH_ICON_VALUES = [
  "workspace",
  "issue",
  "timer",
  "library",
  "chart",
  "tool",
  "grid",
  "account",
] as const satisfies readonly SidebarSwitchIcon[];
const EXTRA_NAV_ICON_VALUES = ["workspace", "issue", "timer", "library", "chart", "tool", "grid"] as const;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;

/**
 * Allows only `https://` URLs (without embedded credentials) or single-slash relative paths (`/...`).
 */
export function safeWorkspaceSwitchHref(href: string): string | null {
  if (typeof href !== "string" || CONTROL_CHAR_PATTERN.test(href)) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" && parsed.hostname.length > 0 && !parsed.username && !parsed.password) {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

const workspaceSwitchSchema = z.object({
  label: z.string(),
  href: z.string(),
  icon: z.enum(SIDEBAR_SWITCH_ICON_VALUES).optional(),
}).strict();

const legacyExtraNavChildSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  href: z.string().min(1),
  active: z.boolean().optional(),
}).strict();
const legacyExtraNavItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  href: z.string().min(1),
  icon: z.enum(EXTRA_NAV_ICON_VALUES).optional(),
  active: z.boolean().optional(),
  children: z.array(legacyExtraNavChildSchema).optional(),
}).strict();
const legacyExtraNavSectionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  items: z.array(legacyExtraNavItemSchema),
}).strict();

/**
 * Validates and normalizes `workspaceSwitch` fail-closed (`undefined` on missing/invalid inputs).
 */
export function normalizeWorkspaceSwitch(value: unknown): SidebarSwitchLink | undefined {
  const parsed = workspaceSwitchSchema.safeParse(value);
  if (!parsed.success || CONTROL_CHAR_PATTERN.test(parsed.data.label)) return undefined;
  const label = parsed.data.label.trim();
  if (!label || label.length > 100) return undefined;
  const href = safeWorkspaceSwitchHref(parsed.data.href);
  if (href === null) return undefined;
  return {
    label,
    href,
    ...(parsed.data.icon !== undefined ? { icon: parsed.data.icon } : {}),
  };
}

function deriveWorkspaceSwitchFromExtraNavSections(value: unknown): SidebarSwitchLink | undefined {
  const parsed = z.array(legacyExtraNavSectionSchema).safeParse(value);
  if (!parsed.success) return undefined;
  let firstValid: SidebarSwitchLink | undefined;
  for (const section of parsed.data) {
    for (const item of section.items) {
      if (CONTROL_CHAR_PATTERN.test(item.label)) continue;
      const trimmedLabel = item.label.trim();
      if (!trimmedLabel || trimmedLabel.length > 100) continue;
      const href = safeWorkspaceSwitchHref(item.href);
      if (href === null) continue;
      const label = trimmedLabel.endsWith("へ切替") ? trimmedLabel : `${trimmedLabel} へ切替`;
      const candidate: SidebarSwitchLink = {
        label,
        href,
        icon: item.icon ?? "workspace",
      };
      if (item.id.toLowerCase() === "workspace") {
        return candidate;
      }
      firstValid ??= candidate;
    }
  }
  return firstValid;
}

const authorizationSchema = identitySchema.extend({
  services: z.array(z.object({
    id: z.enum(SERVICE_IDS),
    name: z.string().min(1),
    href: z.url(),
    icon: z.enum(SERVICE_ICON_NAMES),
  }).strict()),
  circles: z.array(z.object({
    id: z.uuid(),
    name: z.string().min(1),
    iconUrl: z.url().nullable(),
    role: z.enum(["owner", "admin", "member"]),
    permissions: z.array(z.enum(["logset.view", "logset.create", "logset.update", "logset.delete"])),
    works: z.array(z.object({
      id: z.uuid(),
      name: z.string().min(1),
      iconUrl: z.url().nullable(),
      languageSettings: z.object({
        primaryLocale: z.string().min(1).max(63),
        locales: z.array(z.string().min(1).max(63)).min(1).max(20),
      }).strict().nullable(),
    }).strict()),
  }).strict()),
  workspaceSwitch: z.unknown().optional(),
  extraNavSections: z.unknown().optional(),
}).strict();

const li1LinkSchema = z.object({
  id: z.uuid(),
  code: z.string().min(1).max(100),
  fixedUrl: z.url(),
  destinationUrl: z.url(),
  workId: z.uuid(),
  source: z.literal("logset"),
}).strict();

type InternalErrorPayload = { error?: { code?: unknown; message?: unknown } };

function internalStatus(status: number): 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 503 {
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 409
    || status === 413 || status === 422 || status === 429) return status;
  return 503;
}

async function internalRequest<T>(
  env: Bindings,
  path: string,
  input: Record<string, unknown>,
  schema: z.ZodType<T>,
): Promise<T> {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), CROSS_SERVICE_LIMITS.timeoutMs);
  try {
    const response = await env.ACCOUNT.fetch(`https://account.internal${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: abort.signal,
    });
    const payload = await readBoundedJson(response.body, CROSS_SERVICE_LIMITS.responseBytes);
    if (!response.ok) {
      const internal = payload as InternalErrorPayload;
      const code = typeof internal.error?.code === "string" ? internal.error.code : "ACCOUNT_UNAVAILABLE";
      const message = typeof internal.error?.message === "string"
        ? internal.error.message
        : "アカウントへ接続できませんでした。";
      throw new ApiError(internalStatus(response.status), code, message);
    }
    const wrapped = z.object({ data: schema }).safeParse(payload);
    if (!wrapped.success) {
      throw new ApiError(503, "INVALID_ACCOUNT_RESPONSE", "アカウントからの応答を確認できませんでした。");
    }
    return wrapped.data.data;
  } catch (error) {
    if (error instanceof ApiError && error.status !== 413) throw error;
    throw new ApiError(503, "ACCOUNT_UNAVAILABLE", "アカウントへ接続できませんでした。");
  } finally { clearTimeout(timeout); }
}

export function consumeSsoCode(
  env: Bindings,
  input: { code: string; codeVerifier: string },
): Promise<{ account: AccountIdentity; accountSessionId: string }> {
  return internalRequest(env, "/sso/consume", {
    clientId: env.SSO_CLIENT_ID,
    redirectUri: `${env.APP_ORIGIN}/api/v1/auth/callback`,
    code: input.code,
    codeVerifier: input.codeVerifier,
  }, identitySchema);
}

export async function accountAuthorization(
  env: Bindings,
  input: { userId: string; accountSessionId: string },
): Promise<AccountAuthorization> {
  const {
    workspaceSwitch: rawWorkspaceSwitch,
    extraNavSections: rawExtraNavSections,
    ...rest
  } = await internalRequest(env, "/authorization", input, authorizationSchema);
  const workspaceSwitch = rawWorkspaceSwitch !== undefined
    ? normalizeWorkspaceSwitch(rawWorkspaceSwitch)
    : deriveWorkspaceSwitchFromExtraNavSections(rawExtraNavSections);
  return {
    ...rest,
    ...(workspaceSwitch ? { workspaceSwitch } : {}),
  };
}

export function issueLi1Link(
  env: Bindings,
  input: {
    userId: string;
    accountSessionId: string;
    circleId: string;
    workId: string;
    publicOutputId: string;
    destinationUrl: string;
  },
): Promise<z.infer<typeof li1LinkSchema>> {
  return internalRequest(env, "/li1/links/issue", {
    userId: input.userId,
    accountSessionId: input.accountSessionId,
    circleId: input.circleId,
    workId: input.workId,
    outputId: input.publicOutputId,
    destinationUrl: input.destinationUrl,
  }, li1LinkSchema);
}

export function revokeAccountSession(env: Bindings, input: { userId: string; accountSessionId: string }) {
  return internalRequest(env, "/sessions/revoke", input, z.object({ revoked: z.literal(true) }).strict());
}
