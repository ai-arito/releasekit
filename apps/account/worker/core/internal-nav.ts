import type { ExtraNavChildItem, ExtraNavIcon, ExtraNavItem, ExtraNavSection, SidebarSwitchLink } from "@service-arito/ui";
import { z } from "zod";

export const EXTRA_NAV_ICONS = [
  "workspace",
  "issue",
  "timer",
  "library",
  "chart",
  "tool",
  "grid",
] as const satisfies readonly ExtraNavIcon[];

const MAX_INTERNAL_NAV_JSON_LENGTH = 64 * 1024;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;

const staffCircleIdSchema = z.uuid();

const rawExtraNavChildSchema = z.object({
  id: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(100),
  href: z.string().trim().min(1).max(2048),
  active: z.boolean().optional(),
}).strict();

const rawExtraNavItemSchema = z.object({
  id: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(100),
  href: z.string().trim().min(1).max(2048),
  icon: z.enum(EXTRA_NAV_ICONS).optional(),
  active: z.boolean().optional(),
  children: z.array(rawExtraNavChildSchema).max(30).optional(),
}).strict();

const rawExtraNavSectionSchema = z.object({
  id: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(100),
  items: z.array(rawExtraNavItemSchema).max(50),
}).strict();

const rawExtraNavSectionsSchema = z.array(rawExtraNavSectionSchema).max(10);

export type InternalNavEnv = {
  INTERNAL_STAFF_CIRCLE_ID?: string;
  INTERNAL_NAV_ITEMS_JSON?: string;
};

export type ParsedInternalNavConfig = {
  staffCircleId: string;
  sections: ExtraNavSection[];
};

/**
 * Allows only `https://` URLs without embedded credentials or single-slash relative paths (`/...`).
 */
export function safeInternalNavHref(href: string): string | null {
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

function sanitizeNavChild(child: z.infer<typeof rawExtraNavChildSchema>): ExtraNavChildItem | null {
  const safeHref = safeInternalNavHref(child.href);
  if (safeHref === null) return null;
  return {
    id: child.id,
    label: child.label,
    href: safeHref,
    ...(child.active !== undefined ? { active: child.active } : {}),
  };
}

function sanitizeNavItem(item: z.infer<typeof rawExtraNavItemSchema>): ExtraNavItem | null {
  const safeHref = safeInternalNavHref(item.href);
  if (safeHref === null) return null;
  const safeChildren = (item.children ?? [])
    .map(sanitizeNavChild)
    .filter((child): child is ExtraNavChildItem => child !== null);
  return {
    id: item.id,
    label: item.label,
    href: safeHref,
    ...(item.icon !== undefined ? { icon: item.icon } : {}),
    ...(item.active !== undefined ? { active: item.active } : {}),
    ...(safeChildren.length > 0 ? { children: safeChildren } : {}),
  };
}

let lastConfig: { id: InternalNavEnv["INTERNAL_STAFF_CIRCLE_ID"]; json: InternalNavEnv["INTERNAL_NAV_ITEMS_JSON"]; value: ParsedInternalNavConfig | null } | undefined;

export function parseInternalNavConfig(env: InternalNavEnv): ParsedInternalNavConfig | null {
  const { INTERNAL_STAFF_CIRCLE_ID: id, INTERNAL_NAV_ITEMS_JSON: json } = env;
  if (lastConfig && lastConfig.id === id && lastConfig.json === json) return lastConfig.value;
  const value = parseConfig(env);
  lastConfig = { id, json, value };
  return value;
}

/**
 * Parses and validates dynamic internal navigation config from runtime env bindings.
 * Fails closed (`null`) on missing, oversized, malformed, or schema-invalid values.
 */
function parseConfig(env: InternalNavEnv): ParsedInternalNavConfig | null {
  if (typeof env.INTERNAL_STAFF_CIRCLE_ID !== "string") return null;
  const parsedId = staffCircleIdSchema.safeParse(env.INTERNAL_STAFF_CIRCLE_ID.trim());
  if (!parsedId.success) return null;
  const staffCircleId = parsedId.data.toLowerCase();

  if (typeof env.INTERNAL_NAV_ITEMS_JSON !== "string") return null;
  const rawJson = env.INTERNAL_NAV_ITEMS_JSON.trim();
  if (!rawJson || env.INTERNAL_NAV_ITEMS_JSON.length > MAX_INTERNAL_NAV_JSON_LENGTH) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(rawJson);
  } catch {
    return null;
  }

  const parsedSections = rawExtraNavSectionsSchema.safeParse(decoded);
  if (!parsedSections.success) return null;

  const sections: ExtraNavSection[] = [];
  for (const section of parsedSections.data) {
    const items = section.items
      .map(sanitizeNavItem)
      .filter((item): item is ExtraNavItem => item !== null);
    if (items.length === 0) continue;
    sections.push({
      id: section.id,
      label: section.label,
      items,
    });
  }

  if (sections.length === 0) return null;
  return { staffCircleId, sections };
}

/**
 * Returns dynamic extra navigation sections only when the user belongs to the configured
 * active staff circle. Returns `undefined` otherwise so callers omit the key completely.
 */
export function resolveExtraNavSectionsForCircleIds(
  env: InternalNavEnv,
  activeCircleIds: Iterable<string>,
): ExtraNavSection[] | undefined {
  const config = parseInternalNavConfig(env);
  if (!config) return undefined;
  for (const circleId of activeCircleIds) {
    if (circleId.toLowerCase() === config.staffCircleId) {
      return config.sections;
    }
  }
  return undefined;
}

/**
 * Derives a single Workspace footer switch link from validated internal navigation config,
 * preferring the item with `id === "workspace"` (falling back to the first item).
 */
export function resolveWorkspaceSwitchFromConfig(
  config: ParsedInternalNavConfig | null,
): SidebarSwitchLink | undefined {
  if (!config) return undefined;
  let target: ExtraNavItem | undefined;
  for (const section of config.sections) {
    const found = section.items.find((item) => item.id.toLowerCase() === "workspace");
    if (found) {
      target = found;
      break;
    }
  }
  if (!target) {
    target = config.sections[0]?.items[0];
  }
  if (!target) return undefined;
  const trimmedLabel = target.label.trim();
  if (!trimmedLabel) return undefined;
  const label = trimmedLabel.endsWith("へ切替") ? trimmedLabel : `${trimmedLabel} へ切替`;
  return {
    label,
    href: target.href,
    icon: target.icon ?? "workspace",
  };
}

/**
 * Returns a bottom-footer Workspace switch link only when the user belongs to the configured
 * active staff circle. Returns `undefined` otherwise so SaaS responses omit the key completely.
 */
export function resolveWorkspaceSwitchForCircleIds(
  env: InternalNavEnv,
  activeCircleIds: Iterable<string>,
): SidebarSwitchLink | undefined {
  const config = parseInternalNavConfig(env);
  if (!config) return undefined;
  for (const circleId of activeCircleIds) {
    if (circleId.toLowerCase() === config.staffCircleId) {
      return resolveWorkspaceSwitchFromConfig(config);
    }
  }
  return undefined;
}
