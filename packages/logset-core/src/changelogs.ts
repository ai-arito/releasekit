import type { SavedWorkContext } from "@service-arito/brand/contracts";
import { z } from "zod";
import {
  OUTPUT_COLUMNS,
  settingsFromRow,
  orderedLocalizations,
  entriesForOutput,
  type OutputRow,
  type EntryRow,
  type ChangelogEntry,
} from "./changelog-read";
import { dashboardSelection } from "./dashboard-context";
import { missingLocales, type ChangelogLocalization, type ChangelogSettings } from "./changelog";
import type { EntryInput, OutputSettingsInput } from "./changelog-schema";
import { now, randomToken } from "./crypto";
import { LogsetApiError } from "./http";
import { queuePublicCachePurge } from "./public-cache";
import { publicChangelogCacheTag } from "./public-changelog-tag";
import type {
  LogsetAuthorizationContext,
  LogsetPermission,
  LogsetRuntime,
  LogsetSessionAuthorization,
} from "./runtime";
import {
  parseWorkLanguageCurrent,
  sameWorkLanguageOperation,
  withWorkLanguageDeadline,
  workLanguageHash,
  type WorkLanguageApplyFrame,
  type WorkLanguageDeadline,
  type WorkLanguageReceipt,
  type WorkLanguageSettingsFrame,
  type WorkLanguageSnapshot,
} from "./work-languages";

export type { OutputRow, EntryRow, ChangelogEntry } from "./changelog-read";

export type ManagedOutput = {
  id: string;
  publicId: string;
  name: string;
  circle: { id: string; name: string };
  work: { id: string; name: string };
  publicUrl: string;
  jsonUrl: string;
  li1Url: string | null;
  settings: ChangelogSettings;
  createdAt: number;
  updatedAt: number;
};

export type OutputDetail = { output: ManagedOutput; entries: ChangelogEntry[]; hasMore: boolean };

export type DashboardBootstrap<TSnapshot = LogsetSessionAuthorization> = {
  snapshot: TSnapshot;
  outputs: ManagedOutput[];
  detail: OutputDetail | null;
};

type NormalizedEntry = Pick<
  ChangelogEntry,
  "version" | "localizations" | "missingLocales" | "updateType" | "platforms" | "channel" | "status" | "publishedAt"
>;

type AuthorizedContext = {
  circle: LogsetAuthorizationContext["circles"][number];
  work: LogsetAuthorizationContext["circles"][number]["works"][number];
};

function normalizedSettings(
  input: OutputSettingsInput,
  languageSettings: { primaryLocale: string; locales: string[] },
): ChangelogSettings {
  if (new Set(input.optionalFields).size !== input.optionalFields.length) {
    throw new LogsetApiError(422, "DUPLICATE_OPTIONAL_FIELD", "同じ任意項目を複数回指定することはできません。");
  }
  if (new Set(input.updateTypes).size !== input.updateTypes.length) {
    throw new LogsetApiError(422, "DUPLICATE_UPDATE_TYPE", "同じ更新種別を複数回指定することはできません。");
  }
  const hiddenSet = new Set(input.hiddenPublicUpdateTypes ?? []);
  const hiddenPublicUpdateTypes = input.updateTypes.filter((item) => hiddenSet.has(item));
  return {
    primaryLocale: languageSettings.primaryLocale,
    locales: [...languageSettings.locales],
    updateTypes: [...input.updateTypes],
    hiddenPublicUpdateTypes,
    optionalFields: [...input.optionalFields],
  };
}

function normalizedEntry(input: EntryInput, settings: ChangelogSettings): NormalizedEntry {
  const locales = input.localizations.map((localization) => localization.locale);
  if (new Set(locales).size !== locales.length) {
    throw new LogsetApiError(422, "DUPLICATE_LOCALIZATION", "同じ言語の更新内容を複数回指定することはできません。");
  }
  if (!locales.includes(settings.primaryLocale)) {
    throw new LogsetApiError(422, "PRIMARY_LOCALIZATION_REQUIRED", "基準言語の更新内容を入力してください。", {
      locale: settings.primaryLocale,
    });
  }
  const unsupportedLocale = locales.find((locale) => !settings.locales.includes(locale));
  if (unsupportedLocale) {
    throw new LogsetApiError(422, "LOCALE_NOT_ENABLED", "作品で使用していない言語が含まれています。", {
      locale: unsupportedLocale,
    });
  }
  if (input.localizations.some((localization) => Boolean(localization.title?.trim()))
    && !settings.optionalFields.includes("title")) {
    throw new LogsetApiError(422, "OPTIONAL_FIELD_NOT_ENABLED", "タイトルはこの作品で使用されていません。", {
      field: "title",
    });
  }
  if (input.updateType !== undefined && !settings.updateTypes.includes(input.updateType)) {
    throw new LogsetApiError(422, "UPDATE_TYPE_NOT_CONFIGURED", "作品に設定されていない更新種別です。", {
      updateType: input.updateType,
    });
  }
  if (input.platforms !== undefined && !settings.optionalFields.includes("platforms")) {
    throw new LogsetApiError(422, "OPTIONAL_FIELD_NOT_ENABLED", "対象プラットフォームはこの作品で使用されていません。", {
      field: "platforms",
    });
  }
  if (input.channel !== undefined && !settings.optionalFields.includes("channel")) {
    throw new LogsetApiError(422, "OPTIONAL_FIELD_NOT_ENABLED", "リリースチャンネルはこの作品で使用されていません。", {
      field: "channel",
    });
  }
  if (input.platforms && new Set(input.platforms).size !== input.platforms.length) {
    throw new LogsetApiError(422, "DUPLICATE_PLATFORM", "同じプラットフォームを複数回指定することはできません。");
  }

  const version = input.version.trim();
  if (!version) throw new LogsetApiError(422, "VERSION_REQUIRED", "バージョンを入力してください。");
  const localizations = orderedLocalizations(input.localizations.map((localization) => {
    const content = localization.content.trim();
    if (!content) {
      throw new LogsetApiError(422, "CONTENT_REQUIRED", "更新内容を入力してください。", { locale: localization.locale });
    }
    return {
      locale: localization.locale,
      title: localization.title?.trim() || null,
      content,
    };
  }), settings.locales);
  return {
    version,
    localizations,
    missingLocales: missingLocales(settings.locales, localizations),
    updateType: input.updateType ?? null,
    platforms: input.platforms ? [...input.platforms] : [],
    channel: input.channel ?? null,
    status: input.status ?? "published",
    publishedAt: input.publishedAt,
  };
}

function findWorkInAuthorization(
  authorization: LogsetAuthorizationContext,
  workId: string,
): AuthorizedContext | null {
  for (const circle of authorization.circles) {
    const work = circle.works.find((item) => item.id === workId);
    if (work) return { circle, work };
  }
  return null;
}

function findAuthorizedMembership(
  authorization: LogsetAuthorizationContext,
  circleId: string,
  workId: string,
): AuthorizedContext | null {
  const circle = authorization.circles.find((item) => item.id === circleId);
  const work = circle?.works.find((item) => item.id === workId);
  return circle && work ? { circle, work } : null;
}

function outputNotFoundError(): LogsetApiError {
  return new LogsetApiError(404, "OUTPUT_NOT_FOUND", "更新履歴出力が見つかりません。");
}

function entryNotFoundError(): LogsetApiError {
  return new LogsetApiError(404, "ENTRY_NOT_FOUND", "更新履歴が見つかりません。");
}

function assertOutputAccess(
  authorization: LogsetAuthorizationContext,
  row: OutputRow,
  permission: LogsetPermission,
  notFoundError: () => LogsetApiError,
): AuthorizedContext {
  const membership = findAuthorizedMembership(authorization, row.circle_id, row.work_id);
  if (
    !membership
    || (!membership.circle.permissions.includes("logset.view") && !membership.circle.permissions.includes(permission))
  ) {
    throw notFoundError();
  }
  if (!membership.circle.permissions.includes(permission)) {
    throw new LogsetApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。", { permission });
  }
  return membership;
}

function authorizedWork(
  authorization: LogsetAuthorizationContext,
  workId: string,
  permission: LogsetPermission,
): AuthorizedContext {
  for (const circle of authorization.circles) {
    const work = circle.works.find((item) => item.id === workId);
    if (!work) continue;
    if (!circle.permissions.includes(permission)) break;
    return { circle, work };
  }
  throw new LogsetApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。", { permission });
}

function authorizedContext(
  authorization: LogsetAuthorizationContext,
  circleId: string,
  workId: string,
  permission: LogsetPermission,
): AuthorizedContext {
  const circle = authorization.circles.find((item) => item.id === circleId);
  const work = circle?.works.find((item) => item.id === workId);
  if (!circle || !work || !circle.permissions.includes(permission)) {
    throw new LogsetApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。", { permission });
  }
  return { circle, work };
}

function outputFromRow(
  row: OutputRow,
  authorization: LogsetAuthorizationContext,
  publicOrigin: string,
): ManagedOutput {
  return managedOutput(row, authorizedContext(authorization, row.circle_id, row.work_id, "logset.view"), publicOrigin);
}

function managedOutput(row: OutputRow, { circle, work }: AuthorizedContext, publicOrigin: string): ManagedOutput {
  return {
    id: row.id,
    publicId: row.public_id,
    name: row.name,
    circle: { id: circle.id, name: circle.name },
    work: { id: work.id, name: work.name },
    publicUrl: `${publicOrigin}/p/${row.public_id}`,
    jsonUrl: `${publicOrigin}/o/${row.public_id}.json`,
    li1Url: row.li1_url,
    settings: settingsFromRow(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function entryFromNormalized(row: EntryRow, normalized: NormalizedEntry): ChangelogEntry {
  return {
    id: row.id,
    version: normalized.version,
    localizations: normalized.localizations,
    missingLocales: normalized.missingLocales,
    updateType: normalized.updateType,
    platforms: normalized.platforms,
    channel: normalized.channel,
    status: normalized.status,
    publishedAt: normalized.publishedAt,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function outputRow(db: D1Database, outputId: string): Promise<OutputRow> {
  const row = await db.prepare(`SELECT ${OUTPUT_COLUMNS} FROM changelog_outputs WHERE id = ?`)
    .bind(outputId).first<OutputRow>();
  if (!row) throw outputNotFoundError();
  return row;
}

async function outputRowForWork(db: D1Database, workId: string): Promise<OutputRow | null> {
  return db.prepare(`SELECT ${OUTPUT_COLUMNS} FROM changelog_outputs WHERE work_id = ?`)
    .bind(workId).first<OutputRow>();
}

const ENTRY_PAGE_SIZE = 100;

function buildOutputRow(
  context: AuthorizedContext,
  accountId: string,
  settings: ChangelogSettings,
  timestamp: number,
): OutputRow {
  return {
    id: crypto.randomUUID(),
    public_id: randomToken(12),
    circle_id: context.circle.id,
    circle_name: context.circle.name,
    work_id: context.work.id,
    work_name: context.work.name,
    name: `${context.work.name} 更新履歴`,
    primary_locale: settings.primaryLocale,
    enabled_locales_json: JSON.stringify(settings.locales),
    update_types_json: JSON.stringify(settings.updateTypes),
    hidden_public_update_types_json: JSON.stringify(settings.hiddenPublicUpdateTypes),
    optional_fields_json: JSON.stringify(settings.optionalFields),
    li1_link_id: null,
    li1_url: null,
    publication_revision: 1,
    created_by_user_id: accountId,
    created_at: timestamp,
    updated_at: timestamp,
  };
}

function insertOutputStatement(db: D1Database, row: OutputRow, guard: SettingsGuard): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO changelog_outputs
      (id, public_id, circle_id, circle_name, work_id, work_name,
       name, primary_locale, enabled_locales_json, update_types_json, hidden_public_update_types_json, optional_fields_json,
       created_by_user_id, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`,
  ).bind(
    row.id,
    row.public_id,
    row.circle_id,
    row.circle_name,
    row.work_id,
    row.work_name,
    row.name,
    row.primary_locale,
    row.enabled_locales_json,
    row.update_types_json,
    row.hidden_public_update_types_json,
    row.optional_fields_json,
    row.created_by_user_id,
    row.created_at,
    row.updated_at,
    ...guard.bindings,
  );
}

function buildEntryRow(
  outputId: string,
  accountId: string,
  normalized: NormalizedEntry,
  timestamp: number,
): EntryRow {
  return {
    id: crypto.randomUUID(),
    output_id: outputId,
    version: normalized.version,
    update_type: normalized.updateType,
    platforms_json: JSON.stringify(normalized.platforms),
    release_channel: normalized.channel,
    status: normalized.status,
    published_at: normalized.publishedAt,
    created_by_user_id: accountId,
    updated_by_user_id: accountId,
    created_at: timestamp,
    updated_at: timestamp,
  };
}

type SettingsGuard = { sql: string; bindings: unknown[] };

function settingsGuard(output: OutputRow): SettingsGuard {
  return {
    sql: `EXISTS (SELECT 1 FROM changelog_outputs WHERE id = ? AND primary_locale = ? AND enabled_locales_json = ?
      AND update_types_json = ? AND optional_fields_json = ?)`,
    bindings: [output.id, output.primary_locale, output.enabled_locales_json, output.update_types_json, output.optional_fields_json],
  };
}

function insertLocalizationStatements(
  db: D1Database,
  entryId: string,
  localizations: ChangelogLocalization[],
  guard: SettingsGuard,
): D1PreparedStatement[] {
  return localizations.map((localization) => db.prepare(
    `INSERT INTO changelog_entry_localizations (entry_id, locale, title, content)
     SELECT ?, ?, ?, ? WHERE ${guard.sql}`,
  ).bind(entryId, localization.locale, localization.title, localization.content, ...guard.bindings));
}

function insertEntryStatements(
  db: D1Database,
  row: EntryRow,
  localizations: ChangelogLocalization[],
  guard: SettingsGuard,
): D1PreparedStatement[] {
  return [
    db.prepare(
      `INSERT INTO changelog_entries
        (id, output_id, version, update_type, platforms_json, release_channel, status, published_at,
         created_by_user_id, updated_by_user_id, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`,
    ).bind(
      row.id,
      row.output_id,
      row.version,
      row.update_type,
      row.platforms_json,
      row.release_channel,
      row.status,
      row.published_at,
      row.created_by_user_id,
      row.updated_by_user_id,
      row.created_at,
      row.updated_at,
      ...guard.bindings,
    ),
    ...insertLocalizationStatements(db, row.id, localizations, guard),
  ];
}

function settingsChangedError(): LogsetApiError {
  return new LogsetApiError(409, "SETTINGS_CHANGED", "作品の言語または項目設定が変更されました。画面を再読み込みしてからもう一度保存してください。");
}

type LanguageReceiptInput = Pick<WorkLanguageSnapshot,
  "circleId" | "workId" | "revision" | "operationId" | "primaryLocale" | "locales" | "payloadHash">;

type LanguageReceiptRow = {
  work_id: string;
  circle_id: string;
  revision: number;
  operation_id: string | null;
  primary_locale: string;
  locales_json: string;
  payload_hash: string;
  write_active: number;
  applied_at: number;
};

function languageMarker(input: LanguageReceiptInput): SettingsGuard {
  return {
    sql: `EXISTS (SELECT 1 FROM work_language_receipts
      WHERE work_id = ? AND circle_id = ? AND revision = ? AND operation_id IS ?
        AND payload_hash = ? AND primary_locale = ? AND locales_json = ? AND write_active = 1)`,
    bindings: [input.workId, input.circleId, input.revision, input.operationId,
      input.payloadHash, input.primaryLocale, JSON.stringify(input.locales)],
  };
}

function languageReceiptStage(
  db: D1Database,
  input: LanguageReceiptInput,
  options: { allowEqualRevisionActivation: boolean },
): D1PreparedStatement {
  const equalCreation = options.allowEqualRevisionActivation ? ` OR (
    excluded.revision = work_language_receipts.revision
    AND excluded.operation_id IS work_language_receipts.operation_id
    AND excluded.payload_hash = work_language_receipts.payload_hash
    AND excluded.primary_locale = work_language_receipts.primary_locale
    AND excluded.locales_json = work_language_receipts.locales_json)` : "";
  return db.prepare(
    `INSERT INTO work_language_receipts
      (work_id, circle_id, revision, operation_id, primary_locale, locales_json, payload_hash, write_active, applied_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(work_id) DO UPDATE SET
       revision = excluded.revision, operation_id = excluded.operation_id,
       primary_locale = excluded.primary_locale, locales_json = excluded.locales_json,
       payload_hash = excluded.payload_hash, write_active = 1,
       applied_at = CASE WHEN excluded.revision > work_language_receipts.revision
         THEN excluded.applied_at ELSE work_language_receipts.applied_at END
     WHERE work_language_receipts.circle_id = excluded.circle_id
       AND (excluded.revision > work_language_receipts.revision${equalCreation})`,
  ).bind(input.workId, input.circleId, input.revision, input.operationId,
    input.primaryLocale, JSON.stringify(input.locales), input.payloadHash, now());
}

function languageReceiptFinish(db: D1Database, input: LanguageReceiptInput): D1PreparedStatement {
  const marker = languageMarker(input);
  return db.prepare(`UPDATE work_language_receipts SET write_active = 0 WHERE work_id = ? AND ${marker.sql}`)
    .bind(input.workId, ...marker.bindings);
}

async function snapshotFromReceipt(row: LanguageReceiptRow): Promise<WorkLanguageSnapshot> {
  if (row.write_active !== 0) throw new Error("Language receipt was not completed in its batch.");
  const snapshot = await parseWorkLanguageCurrent({ data: {
    protocol: 2, circleId: row.circle_id, workId: row.work_id, configured: true,
    revision: row.revision, operationId: row.operation_id,
    primaryLocale: row.primary_locale, locales: JSON.parse(row.locales_json) as unknown,
    payloadHash: row.payload_hash,
  } }, { circleId: row.circle_id, workId: row.work_id });
  if (!snapshot.configured) throw new Error("Missing configured language receipt.");
  return snapshot;
}

function outputChangedError(): LogsetApiError {
  return new LogsetApiError(409, "OUTPUT_CHANGED", "更新履歴出力が変更されました。もう一度お試しください。");
}

function languageConflictError(): LogsetApiError {
  return new LogsetApiError(409, "WORK_LANGUAGE_REVISION_CONFLICT", "言語設定の版と内容を確認できませんでした。");
}

async function createOutputRow(
  runtime: LogsetRuntime,
  context: AuthorizedContext,
  accountId: string,
  settings: ChangelogSettings,
  snapshot: WorkLanguageSnapshot,
  deadline: WorkLanguageDeadline,
): Promise<OutputRow> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const row = buildOutputRow(context, accountId, settings, now());
    try {
      deadline.check();
      const results = await runtime.db.batch<OutputRow>([
        languageReceiptStage(runtime.db, snapshot, { allowEqualRevisionActivation: true }),
        insertOutputStatement(runtime.db, row, languageMarker(snapshot)),
        languageReceiptFinish(runtime.db, snapshot),
        queuePublicCachePurge(runtime.db, [publicChangelogCacheTag(row.public_id)]),
        runtime.db.prepare(`SELECT ${OUTPUT_COLUMNS} FROM changelog_outputs WHERE id = ?`).bind(row.id),
      ]);
      deadline.check();
      const created = results[4]?.results[0];
      if (!results[1] || results[1].meta.changes < 1 || !created) throw outputChangedError();
      runtime.flushPublicCachePurges();
      return created;
    } catch (error) {
      if (error instanceof Error && error.message.includes("changelog_outputs.work_id")) {
        throw new LogsetApiError(409, "OUTPUT_ALREADY_EXISTS", "この作品の更新履歴出力はすでにあります。");
      }
      if (error instanceof Error && error.message.includes("UNIQUE") && attempt < 4) continue;
      throw error;
    }
  }
  throw new LogsetApiError(503, "PUBLIC_ID_GENERATION_FAILED", "公開JSON URLを作成できませんでした。もう一度お試しください。");
}

type SettingsValidationLocaleRow = { locale: string };
type SettingsValidationCountRow = { count: number };
type SettingsValidationUpdateTypeRow = { update_type: string };
type SettingsValidationUsageRow = {
  title_count: number | null;
  platforms_count: number | null;
  channel_count: number | null;
};

async function validateSettingsChange(
  db: D1Database,
  output: OutputRow,
  settings: ChangelogSettings,
): Promise<void> {
  const results = await db.batch([
    db.prepare(
      `SELECT DISTINCT localization.locale
       FROM changelog_entry_localizations localization
       JOIN changelog_entries entry ON entry.id = localization.entry_id
       WHERE entry.output_id = ?`,
    ).bind(output.id),
    db.prepare(
      `SELECT COUNT(*) AS count
       FROM changelog_entries entry
       LEFT JOIN changelog_entry_localizations localization
         ON localization.entry_id = entry.id AND localization.locale = ?
       WHERE entry.output_id = ? AND localization.entry_id IS NULL`,
    ).bind(settings.primaryLocale, output.id),
    db.prepare(
      "SELECT DISTINCT update_type FROM changelog_entries WHERE output_id = ? AND update_type IS NOT NULL",
    ).bind(output.id),
    db.prepare(
      `SELECT
         SUM(CASE WHEN localization.title IS NOT NULL THEN 1 ELSE 0 END) AS title_count,
         SUM(CASE WHEN entry.platforms_json <> '[]' THEN 1 ELSE 0 END) AS platforms_count,
         SUM(CASE WHEN entry.release_channel IS NOT NULL THEN 1 ELSE 0 END) AS channel_count
       FROM changelog_entries AS entry
       LEFT JOIN changelog_entry_localizations AS localization ON localization.entry_id = entry.id
       WHERE entry.output_id = ?`,
    ).bind(output.id),
  ]) as unknown as [
    D1Result<SettingsValidationLocaleRow>,
    D1Result<SettingsValidationCountRow>,
    D1Result<SettingsValidationUpdateTypeRow>,
    D1Result<SettingsValidationUsageRow>,
  ];
  const usedLocales = results[0].results;
  const missingPrimary = results[1].results[0];
  const usedUpdateTypes = results[2].results;
  const usage = results[3].results[0];

  const removedLocale = usedLocales.find(({ locale }) => !settings.locales.some((value) => value === locale));
  if (removedLocale) {
    throw new LogsetApiError(409, "LOCALE_IN_USE", "この言語で登録された更新履歴があるため、使用言語から外せません。", {
      locale: removedLocale.locale,
    });
  }

  if ((missingPrimary?.count ?? 0) > 0) {
    throw new LogsetApiError(409, "PRIMARY_LOCALE_INCOMPLETE", "すべての更新履歴に翻訳がある言語だけを基準言語にできます。", {
      locale: settings.primaryLocale,
    });
  }

  const removedUpdateType = usedUpdateTypes.find(({ update_type }) => !settings.updateTypes.includes(update_type));
  if (removedUpdateType) {
    throw new LogsetApiError(409, "UPDATE_TYPE_IN_USE", "入力済みの更新履歴があるため、この更新種別を削除できません。", {
      updateType: removedUpdateType.update_type,
    });
  }

  const usedField = [
    { field: "title" as const, count: usage?.title_count ?? 0 },
    { field: "platforms" as const, count: usage?.platforms_count ?? 0 },
    { field: "channel" as const, count: usage?.channel_count ?? 0 },
  ].find(({ field, count }) => count > 0 && !settings.optionalFields.includes(field));
  if (usedField) {
    throw new LogsetApiError(409, "OPTIONAL_FIELD_IN_USE", "入力済みの更新履歴があるため、この任意項目を無効にできません。", {
      field: usedField.field,
    });
  }
}

export async function listOutputs(
  runtime: LogsetRuntime,
  authorization: LogsetAuthorizationContext,
): Promise<ManagedOutput[]> {
  const byCircle = new Map<string, Map<string, AuthorizedContext>>();
  for (const circle of authorization.circles) {
    if (!circle.permissions.includes("logset.view") || !circle.works.length) continue;
    byCircle.set(circle.id, new Map(circle.works.map((work) => [work.id, { circle, work }])));
  }
  const circleIds = [...byCircle.keys()];
  if (circleIds.length === 0) return [];

  const batches: string[][] = [];
  for (let index = 0; index < circleIds.length; index += 50) batches.push(circleIds.slice(index, index + 50));
  const results = await Promise.all(batches.map((ids) => runtime.db.prepare(
    `SELECT ${OUTPUT_COLUMNS}
     FROM changelog_outputs
     WHERE circle_id IN (${ids.map(() => "?").join(",")})
     ORDER BY updated_at DESC`,
  ).bind(...ids).all<OutputRow>()));

  const outputs: ManagedOutput[] = [];
  for (const result of results) {
    for (const row of result.results) {
      const context = byCircle.get(row.circle_id)?.get(row.work_id);
      if (context) outputs.push(managedOutput(row, context, runtime.publicOrigin));
    }
  }
  if (results.length > 1) outputs.sort((left, right) => right.updatedAt - left.updatedAt);
  return outputs;
}

export async function getDashboardBootstrap<TSnapshot extends LogsetSessionAuthorization>(
  runtime: LogsetRuntime,
  authorization: TSnapshot,
  search: string,
  selectedOnly?: { saved: SavedWorkContext },
): Promise<DashboardBootstrap<TSnapshot>> {
  const { selectedWork } = dashboardSelection(authorization.circles, search, selectedOnly?.saved);
  let outputs: ManagedOutput[];
  if (selectedOnly) {
    const row = selectedWork ? await outputRowForWork(runtime.db, selectedWork.id) : null;
    outputs = row && row.circle_id === selectedWork?.circle.id
      ? [outputFromRow(row, authorization, runtime.publicOrigin)] : [];
  } else {
    outputs = await listOutputs(runtime, authorization);
  }
  const selectedOutput = outputs.find((output) => output.work.id === selectedWork?.id);
  return {
    snapshot: authorization,
    outputs,
    detail: selectedOutput
      ? { output: selectedOutput, ...await entriesForOutput(runtime.db, selectedOutput.id, selectedOutput.settings.locales, { offset: 0, limit: ENTRY_PAGE_SIZE }) }
      : null,
  };
}

export async function saveOutputSettings(
  runtime: LogsetRuntime,
  authorization: LogsetAuthorizationContext,
  input: { workId: string; settings: OutputSettingsInput },
): Promise<ManagedOutput> {
  const membership = findWorkInAuthorization(authorization, input.workId);
  if (
    !membership
    || (
      !membership.circle.permissions.includes("logset.view")
      && !membership.circle.permissions.includes("logset.create")
      && !membership.circle.permissions.includes("logset.update")
    )
  ) {
    throw new LogsetApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。");
  }
  const existing = await outputRowForWork(runtime.db, input.workId);
  if (existing && existing.circle_id !== membership.circle.id) {
    throw new LogsetApiError(403, "PERMISSION_DENIED", "この操作を行う権限がありません。");
  }
  const permission = existing ? "logset.update" : "logset.create";
  const context = authorizedWork(authorization, input.workId, permission);
  await runtime.limitOperation(`circle:${context.circle.id}`);
  if (!existing) {
    return withWorkLanguageDeadline(async (deadline) => {
      const current = await runtime.currentAccountWorkLanguages({ circleId: context.circle.id, workId: input.workId }, deadline);
      const snapshot: WorkLanguageSnapshot = current.configured
        ? current
        : {
            protocol: 2,
            circleId: context.circle.id,
            workId: input.workId,
            configured: true,
            primaryLocale: "ja",
            locales: ["ja"],
            payloadHash: await workLanguageHash({
              circleId: context.circle.id,
              workId: input.workId,
              primaryLocale: "ja",
              locales: ["ja"],
            }),
            revision: 0,
            operationId: null,
          };
      const settings = normalizedSettings(input.settings, snapshot);
      const created = await createOutputRow(runtime, context, authorization.account.id, settings, snapshot, deadline);
      return outputFromRow(created, authorization, runtime.publicOrigin);
    });
  }

  authorizedContext(authorization, existing.circle_id, existing.work_id, "logset.update");
  const current = settingsFromRow(existing);
  const settings = normalizedSettings({
    ...input.settings,
    hiddenPublicUpdateTypes: input.settings.hiddenPublicUpdateTypes ?? current.hiddenPublicUpdateTypes,
  }, current);
  await validateSettingsChange(runtime.db, existing, settings);
  const saved = await updateOutputSettingsAtPublicationRevision(runtime.db, existing, settings, now());
  runtime.flushPublicCachePurges();
  return outputFromRow(saved, authorization, runtime.publicOrigin);
}

async function updateOutputSettingsAtPublicationRevision(
  db: D1Database,
  existing: OutputRow,
  settings: ReturnType<typeof normalizedSettings>,
  timestamp: number,
): Promise<OutputRow> {
  const results = await db.batch<OutputRow>([
    db.prepare(
      `UPDATE changelog_outputs
       SET update_types_json = ?, hidden_public_update_types_json = ?, optional_fields_json = ?, updated_at = ?
       WHERE id = ? AND publication_revision = ?`,
    ).bind(
      JSON.stringify(settings.updateTypes),
      JSON.stringify(settings.hiddenPublicUpdateTypes),
      JSON.stringify(settings.optionalFields),
      timestamp,
      existing.id,
      existing.publication_revision,
    ),
    queuePublicCachePurge(db, [publicChangelogCacheTag(existing.public_id)]),
    db.prepare(`SELECT ${OUTPUT_COLUMNS} FROM changelog_outputs WHERE id = ?`).bind(existing.id),
  ]);
  const saved = results[2]?.results[0];
  if (!results[0] || results[0].meta.changes < 1 || !saved) throw outputChangedError();
  return saved;
}

async function assertWorkLanguageReceiptMatchesCircle(
  db: D1Database,
  workId: string,
  circleId: string,
): Promise<void> {
  const receipt = await db.prepare("SELECT circle_id FROM work_language_receipts WHERE work_id = ?")
    .bind(workId).first<{ circle_id: string }>();
  if (receipt && receipt.circle_id !== circleId) {
    throw new LogsetApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
  }
}

export async function validateAccountWorkLanguages(
  runtime: Pick<LogsetRuntime, "db">,
  input: WorkLanguageSettingsFrame,
): Promise<void> {
  const output = await outputRowForWork(runtime.db, input.workId);
  await assertWorkLanguageReceiptMatchesCircle(runtime.db, input.workId, input.circleId);
  if (!output) return;
  if (output.circle_id !== input.circleId) {
    throw new LogsetApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
  }
  const current = settingsFromRow(output);
  const settings = normalizedSettings({
    updateTypes: current.updateTypes,
    hiddenPublicUpdateTypes: current.hiddenPublicUpdateTypes,
    optionalFields: current.optionalFields,
  }, input);
  await validateSettingsChange(runtime.db, output, settings);
}

export async function applyAccountWorkLanguages(
  runtime: Pick<LogsetRuntime, "db" | "flushPublicCachePurges" | "currentAccountWorkLanguages">,
  input: WorkLanguageApplyFrame,
  deadline: WorkLanguageDeadline,
): Promise<WorkLanguageReceipt> {
  const output = await outputRowForWork(runtime.db, input.workId);
  if (output && output.circle_id !== input.circleId) {
    throw new LogsetApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
  }
  const current = await runtime.currentAccountWorkLanguages(input, deadline);
  if (!current.configured || current.revision < input.revision) throw languageConflictError();
  if (current.revision > input.revision) return { ...input, result: "superseded", cachePending: false };
  if (!sameWorkLanguageOperation(current, input)) throw languageConflictError();
  const locales = JSON.stringify(input.locales);
  const marker = languageMarker(input);
  deadline.check();
  let results: D1Result<LanguageReceiptRow>[];
  try {
    results = await runtime.db.batch<LanguageReceiptRow>([
      languageReceiptStage(runtime.db, input, { allowEqualRevisionActivation: false }),
      runtime.db.prepare(
        `UPDATE changelog_outputs
         SET primary_locale = ?, enabled_locales_json = ?, updated_at = MAX(?, updated_at + 1)
         WHERE work_id = ? AND circle_id = ? AND ${marker.sql}
           AND NOT EXISTS (
             SELECT 1 FROM changelog_entries entry
             WHERE entry.output_id = changelog_outputs.id
               AND NOT EXISTS (
                 SELECT 1 FROM changelog_entry_localizations localization
                 WHERE localization.entry_id = entry.id AND localization.locale = ?
               )
           )
           AND NOT EXISTS (
             SELECT 1 FROM changelog_entry_localizations localization
             JOIN changelog_entries entry ON entry.id = localization.entry_id
             WHERE entry.output_id = changelog_outputs.id
               AND localization.locale NOT IN (SELECT value FROM json_each(?))
           )`,
      ).bind(input.primaryLocale, locales, now(), input.workId, input.circleId,
        ...marker.bindings, input.primaryLocale, locales),
      languageReceiptFinish(runtime.db, input),
      ...(output ? [queuePublicCachePurge(runtime.db, [publicChangelogCacheTag(output.public_id)])] : []),
      runtime.db.prepare("SELECT * FROM work_language_receipts WHERE work_id = ?").bind(input.workId),
    ]);
  } catch (error) {
    if (error instanceof Error && error.message.includes("WORK_LANGUAGE_RECEIPT_INCOMPLETE")) {
      await validateAccountWorkLanguages(runtime, input);
      throw outputChangedError();
    }
    if (error instanceof Error && error.message.includes("WORK_CIRCLE_MISMATCH")) {
      throw new LogsetApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
    }
    throw error;
  }
  deadline.check();
  const receipt = results.at(-1)?.results[0];
  if (!results[0] || !receipt) throw new Error("D1 did not return a language receipt.");
  if (output && (results[1]?.meta.changes ?? 0) > 0) {
    runtime.flushPublicCachePurges();
  }
  const snapshot = await snapshotFromReceipt(receipt);
  deadline.check();
  if (snapshot.circleId !== input.circleId) {
    throw new LogsetApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
  }
  if (snapshot.revision > input.revision) return { ...input, result: "superseded", cachePending: false };
  if (!sameWorkLanguageOperation(snapshot, input)) throw languageConflictError();
  return { ...input, result: results[0].meta.changes > 0 ? "applied" : "duplicate", cachePending: false };
}

export const accountDeletionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("circle.deleted"),
    circleId: z.uuid(),
    workId: z.null(),
    occurredAt: z.number().int().positive(),
  }).strict(),
  z.object({
    type: z.literal("work.deleted"),
    circleId: z.uuid(),
    workId: z.uuid(),
    occurredAt: z.number().int().positive(),
  }).strict(),
]);

export type AccountDeletion = z.infer<typeof accountDeletionSchema>;

export async function deleteAccountDeletedData(
  runtime: Pick<LogsetRuntime, "db" | "flushPublicCachePurges">,
  input: AccountDeletion,
): Promise<string[]> {
  if (input.type === "circle.deleted") {
    const results = await runtime.db.batch<{ public_id: string }>([
      runtime.db.prepare("DELETE FROM work_language_receipts WHERE circle_id = ?").bind(input.circleId),
      runtime.db.prepare("DELETE FROM changelog_outputs WHERE circle_id = ? RETURNING public_id").bind(input.circleId),
    ]);
    if (!results[1]) throw new Error("D1 did not return account deletion results.");
    const deletedPublicIds = results[1].results.map((row) => row.public_id);
    if (deletedPublicIds.length > 0) {
      await queuePublicCachePurge(runtime.db, deletedPublicIds.map(publicChangelogCacheTag)).run();
      runtime.flushPublicCachePurges();
    }
    return deletedPublicIds;
  }
  const output = await outputRowForWork(runtime.db, input.workId);
  const receipt = await runtime.db.prepare("SELECT circle_id FROM work_language_receipts WHERE work_id = ?")
    .bind(input.workId).first<{ circle_id: string }>();
  if ((output && output.circle_id !== input.circleId) || (receipt && receipt.circle_id !== input.circleId)) {
    throw new LogsetApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
  }
  const results = await runtime.db.batch<{ public_id: string }>([
    runtime.db.prepare("DELETE FROM work_language_receipts WHERE work_id = ? AND circle_id = ?").bind(input.workId, input.circleId),
    runtime.db.prepare("DELETE FROM changelog_outputs WHERE work_id = ? AND circle_id = ? RETURNING public_id").bind(input.workId, input.circleId),
    ...(output ? [queuePublicCachePurge(runtime.db, [publicChangelogCacheTag(output.public_id)])] : []),
  ]);
  if (!results[1]) throw new Error("D1 did not return account deletion results.");
  const deletedPublicIds = results[1].results.map((row) => row.public_id);
  if (deletedPublicIds.length > 0) {
    runtime.flushPublicCachePurges();
  }
  return deletedPublicIds;
}

export async function getOutput(
  runtime: LogsetRuntime,
  authorization: LogsetAuthorizationContext,
  outputId: string,
  offset = 0,
): Promise<OutputDetail> {
  const row = await outputRow(runtime.db, outputId);
  assertOutputAccess(authorization, row, "logset.view", outputNotFoundError);
  const output = outputFromRow(row, authorization, runtime.publicOrigin);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new LogsetApiError(422, "INVALID_OFFSET", "ページ番号を確認してください。");
  return { output, ...await entriesForOutput(runtime.db, row.id, output.settings.locales, { offset, limit: ENTRY_PAGE_SIZE }) };
}

export async function issueOutputLi1Link(
  runtime: LogsetRuntime,
  authorization: LogsetSessionAuthorization,
  outputId: string,
): Promise<ManagedOutput> {
  const row = await outputRow(runtime.db, outputId);
  assertOutputAccess(authorization, row, "logset.create", outputNotFoundError);
  const output = outputFromRow(row, authorization, runtime.publicOrigin);
  if (output.li1Url) return output;
  await runtime.limitOperation(`circle:${row.circle_id}`);

  const link = await runtime.issueLi1Link({
    userId: authorization.account.id,
    accountSessionId: authorization.accountSessionId,
    circleId: output.circle.id,
    workId: output.work.id,
    publicOutputId: output.publicId,
    destinationUrl: output.publicUrl,
  });
  if (
    (link.destinationUrl !== output.publicUrl && link.destinationUrl !== output.jsonUrl)
    || link.workId !== output.work.id
    || link.source !== "logset"
    || link.fixedUrl !== `https://links.releasekit.example.com/${link.code}`
  ) {
    throw new LogsetApiError(503, "INVALID_ACCOUNT_RESPONSE", "発行したリンクのリンク先を確認できませんでした。");
  }

  const timestamp = now();
  const saved = await runtime.db.prepare(
    `UPDATE changelog_outputs
     SET li1_link_id = ?, li1_url = ?, updated_at = ?
     WHERE id = ? AND li1_link_id IS NULL AND li1_url IS NULL`,
  ).bind(link.id, link.fixedUrl, timestamp, row.id).run();
  if (saved.meta.changes > 0) {
    return outputFromRow({
      ...row,
      li1_link_id: link.id,
      li1_url: link.fixedUrl,
      updated_at: timestamp,
    }, authorization, runtime.publicOrigin);
  }

  return outputFromRow(await outputRow(runtime.db, row.id), authorization, runtime.publicOrigin);
}

export async function deleteOutput(
  runtime: LogsetRuntime,
  authorization: LogsetAuthorizationContext,
  outputId: string,
): Promise<{ deleted: true; id: string; publicId: string; remainingLi1Url: string | null }> {
  const row = await outputRow(runtime.db, outputId);
  assertOutputAccess(authorization, row, "logset.delete", outputNotFoundError);
  const results = await runtime.db.batch([
    runtime.db.prepare("DELETE FROM changelog_outputs WHERE id = ?").bind(row.id),
    queuePublicCachePurge(runtime.db, [publicChangelogCacheTag(row.public_id)]),
  ]);
  if (!results[0] || results[0].meta.changes < 1) {
    throw outputNotFoundError();
  }
  runtime.flushPublicCachePurges();
  return { deleted: true, id: row.id, publicId: row.public_id, remainingLi1Url: row.li1_url };
}

export async function createEntry(
  runtime: LogsetRuntime,
  authorization: LogsetAuthorizationContext,
  input: { outputId: string } & EntryInput,
): Promise<ChangelogEntry> {
  const output = await outputRow(runtime.db, input.outputId);
  assertOutputAccess(authorization, output, "logset.create", outputNotFoundError);
  await runtime.limitOperation(`circle:${output.circle_id}`);
  const normalized = normalizedEntry(input, settingsFromRow(output));
  const timestamp = now();
  const row = buildEntryRow(output.id, authorization.account.id, normalized, timestamp);
  const guard = settingsGuard(output);
  const results = await writeBatch(runtime.db, [
    ...insertEntryStatements(runtime.db, row, normalized.localizations, guard),
    runtime.db.prepare(`UPDATE changelog_outputs SET updated_at = ? WHERE id = ? AND ${guard.sql}`).bind(timestamp, output.id, ...guard.bindings),
    queuePublicCachePurge(runtime.db, [publicChangelogCacheTag(output.public_id)]),
  ]);
  if (!results[0] || results[0].meta.changes < 1) throw settingsChangedError();
  runtime.flushPublicCachePurges();
  return entryFromNormalized(row, normalized);
}

export async function updateEntry(
  runtime: LogsetRuntime,
  authorization: LogsetAuthorizationContext,
  input: { entryId: string } & EntryInput,
): Promise<ChangelogEntry> {
  const row = await runtime.db.prepare(
    `SELECT id, output_id, version, update_type, platforms_json, release_channel, status, published_at,
            created_by_user_id, updated_by_user_id, created_at, updated_at
     FROM changelog_entries WHERE id = ?`,
  ).bind(input.entryId).first<EntryRow>();
  if (!row) throw entryNotFoundError();
  const output = await runtime.db.prepare(`SELECT ${OUTPUT_COLUMNS} FROM changelog_outputs WHERE id = ?`)
    .bind(row.output_id).first<OutputRow>();
  if (!output) throw entryNotFoundError();
  assertOutputAccess(authorization, output, "logset.update", entryNotFoundError);
  await runtime.limitOperation(`circle:${output.circle_id}`);
  const normalized = normalizedEntry(input, settingsFromRow(output));
  const timestamp = now();
  const updated: EntryRow = {
    ...row,
    version: normalized.version,
    update_type: normalized.updateType,
    platforms_json: JSON.stringify(normalized.platforms),
    release_channel: normalized.channel,
    status: normalized.status,
    published_at: normalized.publishedAt,
    updated_by_user_id: authorization.account.id,
    updated_at: timestamp,
  };
  const guard = settingsGuard(output);
  const results = await writeBatch(runtime.db, [
    runtime.db.prepare(
      `UPDATE changelog_entries
       SET version = ?, update_type = ?, platforms_json = ?, release_channel = ?, status = ?, published_at = ?,
           updated_by_user_id = ?, updated_at = ?
       WHERE id = ? AND ${guard.sql}`,
    ).bind(
      updated.version,
      updated.update_type,
      updated.platforms_json,
      updated.release_channel,
      updated.status,
      updated.published_at,
      updated.updated_by_user_id,
      updated.updated_at,
      updated.id,
      ...guard.bindings,
    ),
    runtime.db.prepare(`DELETE FROM changelog_entry_localizations WHERE entry_id = ? AND ${guard.sql}`).bind(updated.id, ...guard.bindings),
    ...insertLocalizationStatements(runtime.db, updated.id, normalized.localizations, guard),
    runtime.db.prepare(`UPDATE changelog_outputs SET updated_at = ? WHERE id = ? AND ${guard.sql}`).bind(timestamp, output.id, ...guard.bindings),
    queuePublicCachePurge(runtime.db, [publicChangelogCacheTag(output.public_id)]),
  ]);
  if (!results[0] || results[0].meta.changes < 1) throw settingsChangedError();
  runtime.flushPublicCachePurges();
  return entryFromNormalized(updated, normalized);
}

export async function deleteEntry(
  runtime: LogsetRuntime,
  authorization: LogsetAuthorizationContext,
  entryId: string,
): Promise<{ deleted: true; id: string }> {
  const row = await runtime.db.prepare("SELECT id, output_id FROM changelog_entries WHERE id = ?")
    .bind(entryId).first<Pick<EntryRow, "id" | "output_id">>();
  if (!row) throw entryNotFoundError();
  const output = await runtime.db.prepare(`SELECT ${OUTPUT_COLUMNS} FROM changelog_outputs WHERE id = ?`)
    .bind(row.output_id).first<OutputRow>();
  if (!output) throw entryNotFoundError();
  assertOutputAccess(authorization, output, "logset.delete", entryNotFoundError);
  await runtime.limitOperation(`circle:${output.circle_id}`);
  const timestamp = now();
  const results = await writeBatch(runtime.db, [
    runtime.db.prepare("DELETE FROM changelog_entries WHERE id = ?").bind(row.id),
    runtime.db.prepare("UPDATE changelog_outputs SET updated_at = ? WHERE id = ?").bind(timestamp, output.id),
    queuePublicCachePurge(runtime.db, [publicChangelogCacheTag(output.public_id)]),
  ]);
  if (!results[0] || results[0].meta.changes < 1) {
    throw entryNotFoundError();
  }
  runtime.flushPublicCachePurges();
  return { deleted: true, id: row.id };
}

async function writeBatch(db: D1Database, statements: D1PreparedStatement[]): Promise<D1Result[]> {
  try { return await db.batch(statements); }
  catch (error) {
    if (String(error).includes("CHANGELOG_LIMIT_REACHED")) throw new LogsetApiError(409, "CHANGELOG_LIMIT_REACHED", "出力の上限は1,000件、本文と見出しの合計10MiBです。");
    throw error;
  }
}
