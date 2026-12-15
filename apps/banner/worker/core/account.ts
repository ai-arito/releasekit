import { z } from "zod";
import type { SidebarSwitchLink } from "@service-arito/ui";
import { SERVICE_ICON_NAMES, SERVICE_IDS } from "../../shared/services";
import { ApiError } from "./http";
import type {
  AccountAuthorization,
  AccountIdentity,
  Bindings,
  IssuedLi1Link,
} from "../types";
import { bannerLi1LinksResponseSchema, issuedLinkSchema } from "../../shared/unified-contracts";
import { CROSS_SERVICE_LIMITS, CROSS_SERVICE_PATHS, type BannerLi1LinksRequest, type BannerLi1LinksResponse } from "@service-arito/brand/contracts";
import { readBoundedJson } from "./contract-request";

const identitySchema = z
  .object({
    account: z.object({
      id: z.uuid(),
      email: z.email(),
      displayName: z.string().min(1),
      avatarUrl: z.url().nullable(),
      theme: z.enum(["system", "light", "dark"]),
      developerMode: z.boolean().optional().default(false),
    }),
    accountSessionId: z.uuid(),
  })
  .strict();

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

const workspaceSwitchSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    href: z.string().trim().min(1).max(2_048),
    icon: z.enum(SIDEBAR_SWITCH_ICON_VALUES).optional(),
  })
  .strict();

const LEGACY_EXTRA_NAV_ICON_VALUES = [
  "workspace",
  "issue",
  "timer",
  "library",
  "chart",
  "tool",
  "grid",
] as const;

const legacyExtraNavSectionSchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    label: z.string().trim().min(1).max(100),
    items: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(100),
            label: z.string().trim().min(1).max(100),
            href: z.string().trim().min(1).max(2_048),
            icon: z.enum(LEGACY_EXTRA_NAV_ICON_VALUES).optional(),
            active: z.boolean().optional(),
            children: z
              .array(
                z
                  .object({
                    id: z.string().trim().min(1).max(100),
                    label: z.string().trim().min(1).max(100),
                    href: z.string().trim().min(1).max(2_048),
                    active: z.boolean().optional(),
                  })
                  .strict(),
              )
              .max(30)
              .optional(),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();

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

const authorizationSchema = identitySchema
  .extend({
    services: z.array(
      z
        .object({
          id: z.enum(SERVICE_IDS),
          name: z.string().min(1),
          href: z.url(),
          icon: z.enum(SERVICE_ICON_NAMES),
        })
        .strict(),
    ),
    circles: z.array(
      z
        .object({
          id: z.uuid(),
          name: z.string().min(1),
          iconUrl: z.url().nullable(),
          role: z.enum(["owner", "admin", "member"]),
          permissions: z.array(
            z.enum([
              "banner.view",
              "banner.create",
              "banner.update",
              "banner.delete",
            ]),
          ),
          linkPermissions: z.array(
            z.enum(["link.view", "link.create", "link.update", "link.delete"]),
          ),
          works: z.array(
            z
              .object({
                id: z.uuid(),
                name: z.string().min(1),
                iconUrl: z.url().nullable(),
                languageSettings: z
                  .object({
                    primaryLocale: z.string().min(1).max(63),
                    locales: z.array(z.string().min(1).max(63)).min(1).max(20),
                  })
                  .strict()
                  .nullable(),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
    workspaceSwitch: z.unknown().optional(),
    extraNavSections: z.unknown().optional(),
  })
  .strict()
  .transform(({ workspaceSwitch, extraNavSections, ...rest }): AccountAuthorization => {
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

const publicWorkSchema = z
  .object({
    id: z.uuid(),
    circleId: z.uuid(),
    languageSettings: z
      .object({
        primaryLocale: z.string().min(1).max(63),
        locales: z.array(z.string().min(1).max(63)).min(1).max(20),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .nullable();

const publicCircleSchema = z
  .object({
    id: z.uuid(),
    works: z.array(
      z
        .object({
          id: z.uuid(),
          languageSettings: z
            .object({
              primaryLocale: z.string().min(1).max(63),
              locales: z.array(z.string().min(1).max(63)).min(1).max(20),
            })
            .strict()
            .nullable(),
        })
        .strict(),
    ),
  })
  .strict()
  .nullable();

type InternalErrorPayload = {
  error?: { code?: unknown; message?: unknown };
};

function internalErrorStatus(
  status: number,
): 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 503 {
  if (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 409 ||
    status === 413 ||
    status === 422 ||
    status === 429
  )
    return status;
  return 503;
}

async function internalRequest<T>(
  env: Bindings,
  path: string,
  input: Record<string, unknown>,
  schema: z.ZodType<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        new ApiError(
          503,
          "ACCOUNT_UNAVAILABLE",
          "account.aritoへ接続できませんでした。",
        ),
      );
    }, CROSS_SERVICE_LIMITS.timeoutMs);
  });
  try {
    return await Promise.race([
      deadline,
      (async () => {
        const response = await env.ACCOUNT.fetch(
          `https://account.internal${path}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
            signal: controller.signal,
          },
        );
        let payload: unknown;
        try {
          payload = await readBoundedJson(
            response,
            CROSS_SERVICE_LIMITS.responseBytes,
            controller.signal,
          );
        } catch {
          throw new ApiError(
            503,
            "INVALID_ACCOUNT_RESPONSE",
            "account.aritoからの応答を確認できませんでした。",
          );
        }
        if (!response.ok) {
          const internal = payload as InternalErrorPayload;
          const code =
            typeof internal.error?.code === "string"
              ? internal.error.code
              : "ACCOUNT_UNAVAILABLE";
          const message =
            typeof internal.error?.message === "string"
              ? internal.error.message
              : "account.aritoへ接続できませんでした。";
          throw new ApiError(
            internalErrorStatus(response.status),
            code,
            message,
          );
        }
        const wrapped = z.object({ data: schema }).safeParse(payload);
        if (!wrapped.success) {
          console.error(
            JSON.stringify({
              message: "account response failed validation",
              issues: wrapped.error.issues.map((issue) => ({
                code: issue.code,
                path: issue.path,
              })),
            }),
          );
          throw new ApiError(
            503,
            "INVALID_ACCOUNT_RESPONSE",
            "account.aritoからの応答を確認できませんでした。",
          );
        }
        return wrapped.data.data;
      })(),
    ]);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      503,
      "ACCOUNT_UNAVAILABLE",
      "account.aritoへ接続できませんでした。",
    );
  } finally {
    clearTimeout(timer!);
  }
}

export function consumeSsoCode(
  env: Bindings,
  input: { code: string; codeVerifier: string },
): Promise<{ account: AccountIdentity; accountSessionId: string }> {
  return internalRequest(
    env,
    "/sso/consume",
    {
      clientId: env.SSO_CLIENT_ID,
      redirectUri: `${env.APP_ORIGIN}/api/v1/auth/callback`,
      code: input.code,
      codeVerifier: input.codeVerifier,
    },
    identitySchema,
  );
}

export function accountAuthorization(
  env: Bindings,
  input: { userId: string; accountSessionId: string },
): Promise<AccountAuthorization> {
  return internalRequest(env, "/authorization", input, authorizationSchema);
}

type ResolvedPublicWork = {
  id: string;
  circleId: string;
  languageSettings: { primaryLocale: string; locales: string[] } | null;
} | null;

type ResolvedPublicCircle = {
  id: string;
  works: Array<{
    id: string;
    languageSettings: { primaryLocale: string; locales: string[] } | null;
  }>;
} | null;

const PUBLIC_WORK_CACHE_TTL_MS = 5 * 60 * 1_000;
const PUBLIC_WORK_CACHE_MAX_ENTRIES = 2_000;
const publicWorkCache = new Map<string, { value: ResolvedPublicWork; expiresAt: number }>();
export function invalidatePublicWorkCache(target: { workId: string } | { circleId: string }): void {
  if ("workId" in target) {
    publicWorkCache.delete(target.workId);
    return;
  }
  for (const [workId, entry] of publicWorkCache) {
    if (entry.value?.circleId === target.circleId) {
      publicWorkCache.delete(workId);
    }
  }
}

export async function resolvePublicWork(
  env: Bindings,
  workId: string,
): Promise<ResolvedPublicWork> {
  const current = Date.now();
  const cached = publicWorkCache.get(workId);
  if (cached) {
    if (cached.expiresAt > current) {
      // Refresh insertion order for LRU eviction.
      publicWorkCache.delete(workId);
      publicWorkCache.set(workId, cached);
      return cached.value;
    }
    publicWorkCache.delete(workId);
  }
  const resolved = await internalRequest(env, "/works/resolve", { workId }, publicWorkSchema);
  if (publicWorkCache.size >= PUBLIC_WORK_CACHE_MAX_ENTRIES) {
    const oldestKey = publicWorkCache.keys().next().value;
    if (oldestKey !== undefined) publicWorkCache.delete(oldestKey);
  }
  publicWorkCache.set(workId, {
    value: resolved,
    expiresAt: Date.now() + PUBLIC_WORK_CACHE_TTL_MS,
  });
  return resolved;
}

export async function resolvePublicCircle(
  env: Bindings,
  circleId: string,
): Promise<ResolvedPublicCircle> {
  return internalRequest(env, "/circles/resolve", { circleId }, publicCircleSchema);
}

export function issuePublicJsonLi1Link(
  env: Bindings,
  input: {
    userId: string;
    accountSessionId: string;
    circleId: string;
    workId: string;
    locale: string;
  },
): Promise<IssuedLi1Link> {
  return internalRequest(
    env,
    "/banner/public-json-links",
    input,
    issuedLinkSchema,
  );
}

export function listLi1Links(
  env: Bindings,
  input: BannerLi1LinksRequest,
): Promise<BannerLi1LinksResponse> {
  return internalRequest(
    env,
    CROSS_SERVICE_PATHS.accountInternal.bannerLi1Links,
    input,
    bannerLi1LinksResponseSchema,
  );
}
