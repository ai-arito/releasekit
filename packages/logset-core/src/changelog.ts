export const MAX_CHANGELOG_LOCALES = 20;
export const MAX_CHANGELOG_UPDATE_TYPES = 30;

export const CHANGELOG_OPTIONAL_FIELDS = [
  { value: "title", label: "タイトル" },
  { value: "platforms", label: "対象プラットフォーム" },
  { value: "channel", label: "リリースチャンネル" },
] as const;

export const CHANGELOG_PLATFORMS = [
  { value: "windows", label: "Windows" },
  { value: "macos", label: "macOS" },
  { value: "linux", label: "Linux" },
  { value: "web", label: "Web" },
  { value: "ios", label: "iOS" },
  { value: "android", label: "Android" },
  { value: "playstation-5", label: "PlayStation 5" },
  { value: "xbox-series", label: "Xbox Series X|S" },
  { value: "nintendo-switch", label: "Nintendo Switch" },
] as const;

export const CHANGELOG_CHANNELS = [
  { value: "stable", label: "正式版" },
  { value: "beta", label: "ベータ" },
  { value: "alpha", label: "アルファ" },
  { value: "test", label: "テスト" },
] as const;

export const CHANGELOG_ENTRY_STATUSES = ["draft", "published"] as const;
export type ChangelogEntryStatus = (typeof CHANGELOG_ENTRY_STATUSES)[number];

export const DEFAULT_OPTIONAL_FIELDS: readonly ChangelogOptionalField[] = ["title"];

export type ChangelogLocale = string;
export type ChangelogOptionalField = (typeof CHANGELOG_OPTIONAL_FIELDS)[number]["value"];
export type ChangelogUpdateType = string;
export type ChangelogPlatform = (typeof CHANGELOG_PLATFORMS)[number]["value"];
export type ChangelogChannel = (typeof CHANGELOG_CHANNELS)[number]["value"];

export type ChangelogSettings = {
  primaryLocale: ChangelogLocale;
  locales: ChangelogLocale[];
  updateTypes: ChangelogUpdateType[];
  hiddenPublicUpdateTypes: ChangelogUpdateType[];
  optionalFields: ChangelogOptionalField[];
};

export type ChangelogLocalization = {
  locale: ChangelogLocale;
  title: string | null;
  content: string;
};

export function missingLocales(
  locales: readonly string[],
  localizations: readonly Pick<ChangelogLocalization, "locale" | "content">[],
): string[] {
  return locales.filter(locale => !localizations.some(item => item.locale === locale && item.content.trim() !== ""));
}

export function publicChangelogEntry(entry: {
  version: string;
  localizations: ChangelogLocalization[];
  updateType: ChangelogUpdateType | null;
  platforms: ChangelogPlatform[];
  channel: ChangelogChannel | null;
  publishedAt: number;
}, includeTitle: boolean) {
  const localizations: Record<string, { title?: string | null; content: string }> = {};
  for (const localization of entry.localizations) {
    localizations[localization.locale] = {
      ...(includeTitle ? { title: localization.title } : {}),
      content: localization.content,
    };
  }
  return {
    version: entry.version,
    localizations,
    ...(entry.updateType ? { updateType: entry.updateType } : {}),
    ...(entry.platforms.length > 0 ? { platforms: entry.platforms } : {}),
    ...(entry.channel ? { channel: entry.channel } : {}),
    publishedAt: new Date(entry.publishedAt).toISOString(),
  };
}

export function canonicalLocale(value: string): string {
  const locales = Intl.getCanonicalLocales(value.trim());
  const locale = locales[0];
  if (locales.length !== 1 || !locale) throw new RangeError("A single language tag is required.");
  return locale;
}

export function optionLabel<T extends string>(
  options: readonly { value: T; label: string }[],
  value: T,
): string {
  const option = options.find((item) => item.value === value);
  if (!option) throw new RangeError(`Unsupported option: ${value}`);
  return option.label;
}
