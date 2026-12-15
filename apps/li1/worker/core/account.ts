import { z } from "zod";
import type { SidebarSwitchLink } from "@service-arito/ui";
import { SERVICE_ICON_NAMES, SERVICE_IDS } from "../../shared/services";
import { ApiError } from "./http";
import { accountJson } from "./account-transport";
import type { AccountAuthorization, AccountIdentity, Bindings } from "../types";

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
] as const;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;

function safeSidebarSwitchHref(href: string): string | null {
  if (typeof href !== "string" || CONTROL_CHAR_PATTERN.test(href)) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed.length > 2_048) return null;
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
  label: z.string().trim().min(1).max(100),
  href: z.string().trim().min(1).max(2_048),
  icon: z.enum(SIDEBAR_SWITCH_ICON_VALUES).optional(),
}).strict();

const LEGACY_EXTRA_NAV_ICON_VALUES = [
  "workspace",
  "issue",
  "timer",
  "library",
  "chart",
  "tool",
  "grid",
] as const;

const legacyExtraNavSectionSchema = z.object({
  id: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(100),
  items: z.array(
    z.object({
      id: z.string().trim().min(1).max(100),
      label: z.string().trim().min(1).max(100),
      href: z.string().trim().min(1).max(2_048),
      icon: z.enum(LEGACY_EXTRA_NAV_ICON_VALUES).optional(),
      active: z.boolean().optional(),
      children: z.array(
        z.object({
          id: z.string().trim().min(1).max(100),
          label: z.string().trim().min(1).max(100),
          href: z.string().trim().min(1).max(2_048),
          active: z.boolean().optional(),
        }).strict(),
      ).max(30).optional(),
    }).strict(),
  ).max(50),
}).strict();

function normalizeWorkspaceSwitchFromLegacySections(input: unknown): SidebarSwitchLink | undefined {
  const parsed = z.array(legacyExtraNavSectionSchema).max(10).safeParse(input);
  if (!parsed.success) return undefined;
  const safeItems = parsed.data.flatMap((section) =>
    section.items.flatMap((item) => {
      const safeHref = safeSidebarSwitchHref(item.href);
      return safeHref ? [{ ...item, href: safeHref }] : [];
    }),
  );
  const target = safeItems.find((item) => item.id.toLowerCase() === "workspace") ?? safeItems[0];
  if (!target) return undefined;
  const label = target.label.endsWith("へ切替") ? target.label : `${target.label} へ切替`;
  return {
    label,
    href: target.href,
    icon: target.icon ?? "workspace",
  };
}

function normalizeWorkspaceSwitch(input: unknown): SidebarSwitchLink | undefined {
  const parsed = workspaceSwitchSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const safeHref = safeSidebarSwitchHref(parsed.data.href);
  if (!safeHref) return undefined;
  return {
    label: parsed.data.label,
    href: safeHref,
    ...(parsed.data.icon !== undefined ? { icon: parsed.data.icon } : {}),
  };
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
    permissions: z.array(z.enum(["link.view", "link.create", "link.update", "link.delete"])),
    works: z.array(z.object({ id: z.uuid(), name: z.string().min(1), iconUrl: z.url().nullable() }).strict()),
  }).strict()),
  workspaceSwitch: z.unknown().optional(),
  extraNavSections: z.unknown().optional(),
}).strict().transform(({ workspaceSwitch, extraNavSections, ...rest }): AccountAuthorization => {
  const normalized =
    workspaceSwitch !== undefined
      ? normalizeWorkspaceSwitch(workspaceSwitch)
      : extraNavSections !== undefined
        ? normalizeWorkspaceSwitchFromLegacySections(extraNavSections)
        : undefined;
  return {
    ...rest,
    ...(normalized ? { workspaceSwitch: normalized } : {}),
  };
});

type InternalErrorPayload = {
  error?: { code?: unknown; message?: unknown };
};

async function internalRequest<T>(env: Bindings, path: string, input: Record<string, string>, schema: z.ZodType<T>): Promise<T> {
  const { response, payload } = await accountJson(env, path, input);
  if (!response.ok) {
    const internal = payload as InternalErrorPayload;
    const code = typeof internal.error?.code === "string" ? internal.error.code : "ACCOUNT_UNAVAILABLE";
    const message = typeof internal.error?.message === "string" ? internal.error.message : "account.aritoへ接続できませんでした。";
    throw new ApiError(response.status === 401 ? 401 : 503, code, message);
  }
  const wrapped = z.object({ data: schema }).safeParse(payload);
  if (!wrapped.success) throw new ApiError(503, "INVALID_ACCOUNT_RESPONSE", "account.aritoからの応答を確認できませんでした。");
  return wrapped.data.data;
}

export function consumeSsoCode(env: Bindings, input: { code: string; codeVerifier: string }): Promise<{ account: AccountIdentity; accountSessionId: string }> {
  return internalRequest(env, "/sso/consume", {
    clientId: env.SSO_CLIENT_ID, redirectUri: `${env.APP_ORIGIN}/api/v1/auth/callback`, code: input.code, codeVerifier: input.codeVerifier,
  }, identitySchema);
}

export function accountAuthorization(env: Bindings, input: { userId: string; accountSessionId: string }): Promise<AccountAuthorization> {
  return internalRequest(env, "/authorization", input, authorizationSchema);
}

export function revokeAccountSession(env: Bindings, input: { userId: string; accountSessionId: string }): Promise<{ revoked: true }> {
  return internalRequest(env, "/sessions/revoke", input, z.object({ revoked: z.literal(true) }).strict());
}
