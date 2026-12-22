import {
  CHANGELOG_CHANNELS,
  CHANGELOG_PLATFORMS,
  MAX_CHANGELOG_UPDATE_TYPES,
  publicChangelogEntry,
  type ChangelogChannel,
  type ChangelogLocale,
  type ChangelogOptionalField,
  type ChangelogPlatform,
  type ChangelogUpdateType,
} from "./changelog";
import { getPublicChangelogSource, type ChangelogEntry } from "./changelog-read";
import { sha256 } from "./crypto";
import { publicChangelogCacheTag } from "./public-changelog-tag";

export { publicChangelogCacheTag };

export type PublicChangelogFilter = { channel?: ChangelogChannel; platform?: ChangelogPlatform };

const CHANNEL_VALUES: readonly string[] = CHANGELOG_CHANNELS.map((option) => option.value);
const PLATFORM_VALUES: readonly string[] = CHANGELOG_PLATFORMS.map((option) => option.value);

function isChannel(value: string): value is ChangelogChannel {
  return CHANNEL_VALUES.includes(value);
}

function isPlatform(value: string): value is ChangelogPlatform {
  return PLATFORM_VALUES.includes(value);
}

export function parsePublicChangelogFilter(url: URL): PublicChangelogFilter | null {
  const filter: PublicChangelogFilter = {};
  const seen = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (seen.has(key)) return null;
    seen.add(key);
    if (key === "channel" && isChannel(value)) filter.channel = value;
    else if (key === "platform" && isPlatform(value)) filter.platform = value;
    else return null;
  }
  return filter;
}

export type PublicPageFilter = PublicChangelogFilter & {
  lang?: string;
  hide?: ChangelogUpdateType[];
  type?: ChangelogUpdateType[];
};

export function parsePublicPageFilter(url: URL): PublicPageFilter | null {
  const filter: PublicPageFilter = {};
  const seenSingle = new Set<string>();
  const hide: string[] = [];
  const type: string[] = [];
  for (const [key, rawValue] of url.searchParams) {
    if (key === "hide" || key === "type") {
      const value = rawValue.trim();
      if (!value || value.length > 60) return null;
      const target = key === "hide" ? hide : type;
      if (target.length >= MAX_CHANGELOG_UPDATE_TYPES) return null;
      target.push(value);
      continue;
    }
    if (seenSingle.has(key)) return null;
    seenSingle.add(key);
    if (key === "channel" && isChannel(rawValue)) filter.channel = rawValue;
    else if (key === "platform" && isPlatform(rawValue)) filter.platform = rawValue;
    else if (key === "lang" && /^[A-Za-z0-9-]{1,35}$/u.test(rawValue)) filter.lang = rawValue;
    else return null;
  }
  if (hide.length > 0) filter.hide = hide;
  if (type.length > 0) filter.type = type;
  return filter;
}

export function resolvePublicPageLocale(
  available: readonly string[],
  primaryLocale: string,
  requested?: string,
): string {
  if (!requested) return primaryLocale;
  const lowered = requested.toLowerCase();
  const exact = available.find((item) => item.toLowerCase() === lowered);
  if (exact) return exact;
  const parts = lowered.split("-");
  for (let len = parts.length - 1; len > 0; len -= 1) {
    const parent = parts.slice(0, len).join("-");
    const match = available.find((item) => item.toLowerCase() === parent);
    if (match) return match;
  }
  return primaryLocale;
}

function parseStoredStringArray(json: string | string[]): string[] {
  if (Array.isArray(json)) return json;
  try {
    const parsed: unknown = JSON.parse(json);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
    }
  } catch {
  }
  return [];
}

export function normalizePublicPageFilter(
  filter: PublicPageFilter,
  primaryLocale: string,
  enabledLocalesJson: string | string[],
  updateTypesJson: string | string[] = "[]",
  hiddenPublicUpdateTypesJson: string | string[] = "[]",
): PublicPageFilter {
  const normalized: PublicPageFilter = {};
  if (filter.channel) normalized.channel = filter.channel;
  if (filter.platform) normalized.platform = filter.platform;

  if (filter.lang) {
    const parsedLocales = parseStoredStringArray(enabledLocalesJson);
    const available = parsedLocales.length > 0 ? parsedLocales : [primaryLocale];
    const resolved = resolvePublicPageLocale(available, primaryLocale, filter.lang);
    if (resolved !== primaryLocale) {
      normalized.lang = resolved;
    }
  }

  const updateTypes = parseStoredStringArray(updateTypesJson);
  const makerHiddenSet = new Set(parseStoredStringArray(hiddenPublicUpdateTypesJson));
  const visibleUpdateTypes = updateTypes.filter((item) => !makerHiddenSet.has(item));

  if (visibleUpdateTypes.length > 0 && ((filter.type && filter.type.length > 0) || (filter.hide && filter.hide.length > 0))) {
    const requestedTypes = new Set(filter.type ?? []);
    const validTypes = visibleUpdateTypes.filter((item) => requestedTypes.has(item));
    let canonicalHide: string[];
    if (validTypes.length > 0) {
      const validTypeSet = new Set(validTypes);
      canonicalHide = visibleUpdateTypes.filter((item) => !validTypeSet.has(item));
    } else {
      const requestedHides = new Set(filter.hide ?? []);
      canonicalHide = visibleUpdateTypes.filter((item) => requestedHides.has(item));
    }
    if (canonicalHide.length > 0) {
      normalized.hide = canonicalHide;
    }
  }

  return normalized;
}

export function canonicalPublicPageUrl(url: URL, filter: PublicPageFilter): URL {
  const canonical = new URL(url.pathname, url.origin);
  if (filter.lang) canonical.searchParams.set("lang", filter.lang);
  if (filter.channel) canonical.searchParams.set("channel", filter.channel);
  if (filter.platform) canonical.searchParams.set("platform", filter.platform);
  for (const hidden of filter.hide ?? []) {
    canonical.searchParams.append("hide", hidden);
  }
  return canonical;
}

function matchesFilter(entry: ChangelogEntry, filter: PublicChangelogFilter): boolean {
  if (filter.channel && entry.channel !== null && entry.channel !== filter.channel) return false;
  if (filter.platform && entry.platforms.length > 0 && !entry.platforms.includes(filter.platform)) return false;
  return true;
}

type PublicEntry = {
  version: string;
  localizations: Record<string, { title?: string | null; content: string }>;
  updateType?: ChangelogUpdateType;
  platforms?: ChangelogPlatform[];
  channel?: ChangelogChannel;
  publishedAt: string;
};

type PublicChangelog = {
  primaryLocale: ChangelogLocale;
  locales: ChangelogLocale[];
  updateTypes: ChangelogUpdateType[];
  optionalFields: ChangelogOptionalField[];
  entries: PublicEntry[];
};

export type PublicChangelogData = {
  output: { name: string; workName: string; circleName: string };
  hiddenPublicUpdateTypes: ChangelogUpdateType[];
  value: PublicChangelog;
  etag: string;
  nextPublishAt: number | null;
};

export async function loadPublicPageFromDb(
  db: D1Database,
  publicId: string,
  publishedThrough: number,
  filter: PublicChangelogFilter,
): Promise<Omit<PublicChangelogData, "etag"> | null> {
  const source = await getPublicChangelogSource(db, publicId, publishedThrough);
  if (!source) return null;
  const hiddenUpdateTypes = new Set(source.settings.hiddenPublicUpdateTypes);
  const value: PublicChangelog = {
    primaryLocale: source.settings.primaryLocale,
    locales: source.settings.locales,
    updateTypes: source.settings.updateTypes.filter((item) => !hiddenUpdateTypes.has(item)),
    optionalFields: source.settings.optionalFields,
    entries: source.entries
      .filter((entry) => entry.updateType === null || !hiddenUpdateTypes.has(entry.updateType))
      .filter((entry) => matchesFilter(entry, filter))
      .map((entry) => publicChangelogEntry(entry, source.settings.optionalFields.includes("title"))),
  };
  return {
    output: source.output,
    hiddenPublicUpdateTypes: source.settings.hiddenPublicUpdateTypes,
    value,
    nextPublishAt: source.nextPublishAt,
  };
}

export async function loadPublicChangelogFromDb(
  ...args: Parameters<typeof loadPublicPageFromDb>
): Promise<(PublicChangelogData & { body: string }) | null> {
  const page = await loadPublicPageFromDb(...args);
  if (!page) return null;
  const body = JSON.stringify(page.value);
  return { ...page, body, etag: `"${await sha256(body)}"` };
}
