import {
  CHANGELOG_CHANNELS, CHANGELOG_ENTRY_STATUSES, CHANGELOG_OPTIONAL_FIELDS, CHANGELOG_PLATFORMS, canonicalLocale, missingLocales,
  type ChangelogChannel, type ChangelogEntryStatus, type ChangelogLocalization, type ChangelogOptionalField,
  type ChangelogPlatform, type ChangelogSettings, type ChangelogUpdateType,
} from "./changelog";

export type OutputRow = {
  id: string;
  public_id: string;
  circle_id: string;
  circle_name: string;
  work_id: string;
  work_name: string;
  name: string;
  primary_locale: string;
  enabled_locales_json: string;
  update_types_json: string;
  hidden_public_update_types_json: string;
  optional_fields_json: string;
  li1_link_id: string | null;
  li1_url: string | null;
  publication_revision: number;
  created_by_user_id: string;
  created_at: number;
  updated_at: number;
};

export type EntryRow = {
  id: string;
  output_id: string;
  version: string;
  update_type: string | null;
  platforms_json: string;
  release_channel: string | null;
  status: string;
  published_at: number;
  created_by_user_id: string;
  updated_by_user_id: string;
  created_at: number;
  updated_at: number;
};

type EntryWithLocalizationRow = EntryRow & {
  locale: string | null;
  localized_title: string | null;
  localized_content: string | null;
};

export type ChangelogEntry = {
  id: string;
  version: string;
  localizations: ChangelogLocalization[];
  missingLocales: string[];
  updateType: ChangelogUpdateType | null;
  platforms: ChangelogPlatform[];
  channel: ChangelogChannel | null;
  status: ChangelogEntryStatus;
  publishedAt: number;
  createdAt: number;
  updatedAt: number;
};

export const OUTPUT_COLUMNS = `id, public_id, circle_id, circle_name, work_id, work_name,
  name, primary_locale, enabled_locales_json, update_types_json, hidden_public_update_types_json, optional_fields_json,
  li1_link_id, li1_url, publication_revision, created_by_user_id, created_at, updated_at`;

function optionIncludes<T extends string>(
  options: readonly { value: T }[],
  value: string,
): value is T {
  return options.some((option) => option.value === value);
}

function isOptionalField(value: string): value is ChangelogOptionalField {
  return optionIncludes(CHANGELOG_OPTIONAL_FIELDS, value);
}

function isPlatform(value: string): value is ChangelogPlatform {
  return optionIncludes(CHANGELOG_PLATFORMS, value);
}

function isChannel(value: string): value is ChangelogChannel {
  return optionIncludes(CHANGELOG_CHANNELS, value);
}

function isEntryStatus(value: string): value is ChangelogEntryStatus {
  return (CHANGELOG_ENTRY_STATUSES as readonly string[]).includes(value);
}

function parseStoredArray<T extends string>(
  serialized: string,
  isValue: (value: string) => value is T,
  field: string,
): T[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new Error(`${field} is not valid JSON.`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${field} must be an array.`);
  const result: T[] = [];
  for (const item of parsed) {
    if (typeof item !== "string" || !isValue(item)) throw new Error(`${field} contains an unsupported value.`);
    result.push(item);
  }
  return result;
}

function parseStoredStrings(serialized: string, field: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new Error(`${field} is not valid JSON.`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${field} must be an array.`);
  if (parsed.some((item) => typeof item !== "string")) throw new Error(`${field} must contain strings.`);
  return parsed;
}

export function settingsFromRow(row: OutputRow): ChangelogSettings {
  let primaryLocale: string;
  try {
    primaryLocale = canonicalLocale(row.primary_locale);
  } catch {
    throw new Error("primary_locale is not a valid language tag.");
  }
  if (primaryLocale !== row.primary_locale) throw new Error("primary_locale is not canonical.");
  const locales = parseStoredStrings(row.enabled_locales_json, "enabled_locales_json");
  for (const locale of locales) {
    try {
      if (canonicalLocale(locale) !== locale) throw new Error();
    } catch {
      throw new Error("enabled_locales_json contains an invalid language tag.");
    }
  }
  const updateTypes = parseStoredStrings(row.update_types_json, "update_types_json");
  const rawHiddenUpdateTypes = parseStoredStrings(row.hidden_public_update_types_json, "hidden_public_update_types_json");
  const optionalFields = parseStoredArray(row.optional_fields_json, isOptionalField, "optional_fields_json");
  if (!locales.includes(primaryLocale)) throw new Error("primary_locale is not enabled.");
  if (new Set(locales).size !== locales.length) throw new Error("enabled_locales_json contains duplicates.");
  if (new Set(updateTypes).size !== updateTypes.length) throw new Error("update_types_json contains duplicates.");
  const hiddenSet = new Set(rawHiddenUpdateTypes);
  const hiddenPublicUpdateTypes = updateTypes.filter((item) => hiddenSet.has(item));
  return { primaryLocale, locales, updateTypes, hiddenPublicUpdateTypes, optionalFields };
}

export function orderedLocalizations(localizations: ChangelogLocalization[], locales: string[]): ChangelogLocalization[] {
  const position = (locale: string) => {
    const index = locales.indexOf(locale);
    if (index < 0) throw new Error(`Localization ${locale} is not an enabled language.`);
    return index;
  };
  return [...localizations].sort((left, right) => position(left.locale) - position(right.locale));
}

function entryFromRows(rows: EntryWithLocalizationRow[], locales: string[]): ChangelogEntry[] {
  const entries: ChangelogEntry[] = [];
  for (const row of rows) {
    if (row.locale === null || row.localized_content === null) {
      throw new Error(`Entry ${row.id} does not have a valid localization.`);
    }
    try {
      if (canonicalLocale(row.locale) !== row.locale) throw new Error();
    } catch {
      throw new Error(`Entry ${row.id} has an invalid language tag.`);
    }
    let entry = entries.at(-1);
    if (!entry || entry.id !== row.id) {
      if (row.release_channel !== null && !isChannel(row.release_channel)) {
        throw new Error(`Entry ${row.id} has an unsupported release channel.`);
      }
      if (!isEntryStatus(row.status)) {
        throw new Error(`Entry ${row.id} has an unsupported status.`);
      }
      entry = {
        id: row.id,
        version: row.version,
        localizations: [],
        missingLocales: [],
        updateType: row.update_type,
        platforms: parseStoredArray(row.platforms_json, isPlatform, "platforms_json"),
        channel: row.release_channel,
        status: row.status,
        publishedAt: row.published_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
      entries.push(entry);
    }
    entry.localizations.push({
      locale: row.locale,
      title: row.localized_title,
      content: row.localized_content,
    });
  }
  for (const entry of entries) {
    entry.localizations = orderedLocalizations(entry.localizations, locales);
    entry.missingLocales = missingLocales(locales, entry.localizations);
  }
  return entries;
}

type EntryPage = { entries: ChangelogEntry[]; hasMore: boolean };

export async function entriesForOutput(
  db: D1Database,
  outputId: string,
  locales: string[],
  page: { offset: number; limit: number; publishedThrough?: number | null },
): Promise<EntryPage> {
  const isPublic = page.publishedThrough !== undefined;
  const visible = isPublic ? " AND status = 'published' AND published_at <= ?" : "";
  const orderInner = isPublic
    ? "published_at DESC, created_at DESC, id DESC"
    : "CASE WHEN status = 'draft' THEN 0 ELSE 1 END ASC, CASE WHEN status = 'draft' THEN updated_at ELSE published_at END DESC, created_at DESC, id DESC";
  const orderOuter = isPublic
    ? "entry.published_at DESC, entry.created_at DESC, entry.id DESC, localization.locale ASC"
    : "CASE WHEN entry.status = 'draft' THEN 0 ELSE 1 END ASC, CASE WHEN entry.status = 'draft' THEN entry.updated_at ELSE entry.published_at END DESC, entry.created_at DESC, entry.id DESC, localization.locale ASC";
  const bindings = isPublic
    ? [outputId, page.publishedThrough ?? -1, page.limit + 1, page.offset]
    : [outputId, page.limit + 1, page.offset];
  const rows = await db.prepare(
    `SELECT entry.id, entry.output_id, entry.version, entry.update_type, entry.platforms_json,
            entry.release_channel, entry.status, entry.published_at, entry.created_by_user_id,
            entry.updated_by_user_id, entry.created_at, entry.updated_at,
            localization.locale, localization.title AS localized_title,
            localization.content AS localized_content
     FROM (SELECT * FROM changelog_entries WHERE output_id = ?${visible} ORDER BY ${orderInner} LIMIT ? OFFSET ?) entry
     LEFT JOIN changelog_entry_localizations localization ON localization.entry_id = entry.id
     ORDER BY ${orderOuter}`,
  ).bind(...bindings).all<EntryWithLocalizationRow>();
  const entries = entryFromRows(rows.results, locales);
  return { entries: entries.slice(0, page.limit), hasMore: entries.length > page.limit };
}

export async function getPublicChangelogSource(
  db: D1Database,
  publicId: string,
  publishedThrough: number,
): Promise<{
  output: { name: string; workName: string; circleName: string };
  settings: ChangelogSettings;
  entries: ChangelogEntry[];
  nextPublishAt: number | null;
} | null> {
  const output = await db.prepare(`SELECT ${OUTPUT_COLUMNS} FROM changelog_outputs WHERE public_id = ?`)
    .bind(publicId).first<OutputRow>();
  if (!output) return null;
  const settings = settingsFromRow(output);
  const hiddenTypes = settings.hiddenPublicUpdateTypes;
  const hiddenTypeExclusionSql = hiddenTypes.length > 0
    ? ` AND (update_type IS NULL OR update_type NOT IN (${hiddenTypes.map(() => "?").join(", ")}))`
    : "";
  const results = await db.batch([
    db.prepare(
      `SELECT entry.id, entry.output_id, entry.version, entry.update_type, entry.platforms_json,
              entry.release_channel, entry.status, entry.published_at, entry.created_by_user_id,
              entry.updated_by_user_id, entry.created_at, entry.updated_at,
              localization.locale, localization.title AS localized_title,
              localization.content AS localized_content
       FROM (
         SELECT * FROM changelog_entries
         WHERE output_id = ? AND status = 'published' AND published_at <= ?
         ORDER BY published_at DESC, created_at DESC, id DESC
         LIMIT 1000
       ) entry
       LEFT JOIN changelog_entry_localizations localization ON localization.entry_id = entry.id
       ORDER BY entry.published_at DESC, entry.created_at DESC, entry.id DESC, localization.locale ASC`,
    ).bind(output.id, publishedThrough),
    db.prepare(
      `SELECT MIN(published_at) AS next_publish_at
       FROM changelog_entries
       WHERE output_id = ? AND status = 'published' AND published_at > ?${hiddenTypeExclusionSql}`,
    ).bind(output.id, publishedThrough, ...hiddenTypes),
  ]) as unknown as [
    D1Result<EntryWithLocalizationRow>,
    D1Result<{ next_publish_at: number | null }>,
  ];
  const entries = entryFromRows(results[0].results, settings.locales);
  const nextPublishAt = results[1].results[0]?.next_publish_at ?? null;
  return {
    output: { name: output.name, workName: output.work_name, circleName: output.circle_name },
    settings,
    entries,
    nextPublishAt,
  };
}
