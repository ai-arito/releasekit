import { z } from "zod";
import {
  applyWorkLanguageChange as applyBannerWorkLanguages,
  BannerApiError,
  fenceWorkLanguages,
  validateWorkLanguageChange as validateBannerWorkLanguages,
  WireError as BannerWireError,
} from "@service-arito/banner-core/worker";
import {
  applyAccountWorkLanguages,
  LogsetApiError,
  validateAccountWorkLanguages,
  type WorkLanguageCurrent,
  type WorkLanguageDeadline,
} from "@service-arito/logset-core/worker";
import type { WorkLanguageSettings } from "../../shared/work-languages";
import type { Bindings } from "../types";
import { now } from "./crypto";
import type { AuditInput } from "./db";
import { ApiError } from "./http";
import { readBoundedJson } from "./bounded-json";
import { createAccountBannerRuntime } from "./banner-runtime";
import { createAccountLogsetRuntime } from "./logset-runtime";
import { requirePermissionForUser } from "./permissions";
import { verifyInternalSession } from "./shared-account";
import { workLanguageSettingsSchema, workLanguagesFromRow } from "./work-languages";

const PROVIDERS = ["banner", "logset"] as const;
type Provider = typeof PROVIDERS[number];
const PENDING_CODES = ["PENDING", "UNAVAILABLE", "TIMEOUT", "INVALID_RESPONSE", "CONFLICT", "CACHE_PENDING", "SUPERSEDED"] as const;
type PendingCode = typeof PENDING_CODES[number];
const MAX_BODY_BYTES = 16 * 1024;
const OPERATION_TIMEOUT_MS = 10_000;
const scopeSchema = z.object({ protocol: z.literal(2), circleId: z.uuid(), workId: z.uuid() }).strict();
const operationIdSchema = z.uuid().refine((value) => value === value.toLowerCase());
const revisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const hashSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const localeSchema = z.string().min(1).max(63).refine((value) => {
  try {
    const canonical = Intl.getCanonicalLocales(value);
    return canonical.length === 1 && canonical[0] === value;
  } catch { return false; }
});
const settingsShape = { primaryLocale: localeSchema, locales: z.array(localeSchema).min(1).max(20) };
function checkSettings(value: WorkLanguageSettings, context: z.RefinementCtx): void {
  if (new Set(value.locales).size !== value.locales.length || !value.locales.includes(value.primaryLocale)) {
    context.addIssue({ code: "custom", message: "作品の言語設定を確認してください。" });
  }
}
const settingsFrameShape = { ...scopeSchema.shape, ...settingsShape, payloadHash: hashSchema };
const settingsFrameSchema = z.object(settingsFrameShape).strict().superRefine(checkSettings);
const applyFrameSchema = z.object({ ...settingsFrameShape, revision: revisionSchema, operationId: operationIdSchema })
  .strict().superRefine(checkSettings);
const validationCodes = new Set([
  "LOCALE_IN_USE", "PRIMARY_LOCALE_INCOMPLETE", "LANGUAGE_IN_USE", "CIRCLE_BANNER_DEFAULT_IN_USE", "DEFAULT_LANGUAGE_VARIANT_REQUIRED",
  "WORK_CIRCLE_MISMATCH", "WORK_NOT_FOUND", "CIRCLE_NOT_FOUND", "VALIDATION_ERROR",
]);

type SettingsFrame = z.infer<typeof settingsFrameSchema>;
type ApplyFrame = z.infer<typeof applyFrameSchema>;
type SourceRow = {
  work_id: string; circle_id: string; work_status: string; circle_status: string;
  primary_locale: string | null; enabled_locales_json: string | null; updated_at: number;
  sync_circle_id: string | null; revision: number | null; operation_id: string | null;
  sync_primary_locale: string | null; locales_json: string | null; payload_hash: string | null;
  write_active: number | null; banner_ack_revision: number | null; logset_ack_revision: number | null;
  banner_error_code: string | null; logset_error_code: string | null;
};
type SourceSnapshot = { row: SourceRow; languageSettings: WorkLanguageSettings | null; frame: ApplyFrame | null };
type Synchronization = {
  protocol: 2; circleId: string; workId: string; revision: number; operationId: string; payloadHash: string;
  status: "complete" | "pending"; pendingProviders: Provider[]; failures: Array<{ service: Provider; code: PendingCode }>;
};
type PublicResult = { languageSettings: WorkLanguageSettings; updatedAt: number; synchronization: Synchronization };

export async function workLanguageHash(value: { circleId: string; workId: string } & WorkLanguageSettings): Promise<string> {
  const payload = JSON.stringify({ circleId: value.circleId, workId: value.workId,
    primaryLocale: value.primaryLocale, locales: value.locales });
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function timeoutError(): ApiError {
  return new ApiError(503, "WORK_LANGUAGE_TIMEOUT", "言語設定の確認が期限内に完了しませんでした。最新の状態を確認してください。");
}
type Budget = { signal: AbortSignal; check(): void; remaining(): number };

/** The independent timer also expires when the Workers clock does not advance. */
export async function withWorkLanguageDeadline<T>(operation: (budget: Budget) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const end = Date.now() + OPERATION_TIMEOUT_MS;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expire = (): never => { expired = true; controller.abort(); throw timeoutError(); };
  const budget: Budget = {
    signal: controller.signal,
    check() { if (expired || Date.now() >= end) expire(); },
    remaining() { budget.check(); const remaining = end - Date.now(); if (remaining <= 0) expire(); return remaining; },
  };
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { expired = true; controller.abort(); reject(timeoutError()); }, OPERATION_TIMEOUT_MS);
  });
  try {
    return await Promise.race([operation(budget).then((value) => { budget.check(); return value; }), timeout]);
  } finally { expired = true; controller.abort(); if (timer !== undefined) clearTimeout(timer); }
}

async function languageJson(message: Request | Response, budget: Budget): Promise<unknown> {
  budget.check();
  if (message.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    throw new ApiError(422, "VALIDATION_ERROR", "JSON形式の言語設定が必要です。");
  }
  const value = await readBoundedJson(message, MAX_BODY_BYTES, budget.signal);
  budget.check();
  return value;
}

class DeliveryError extends Error {
  constructor(readonly code: PendingCode) { super(code); }
}

function sameBody(a: SettingsFrame, b: SettingsFrame): boolean {
  return a.protocol === b.protocol && a.circleId === b.circleId && a.workId === b.workId
    && a.primaryLocale === b.primaryLocale && JSON.stringify(a.locales) === JSON.stringify(b.locales)
    && a.payloadHash === b.payloadHash;
}
async function validateProviders(env: Bindings, frame: SettingsFrame, budget: Budget): Promise<void> {
  try {
    await Promise.all(PROVIDERS.map(async (provider) => {
      if (provider === "logset") {
        budget.check();
        try {
          await validateAccountWorkLanguages(createAccountLogsetRuntime(env), frame);
        } catch (error) {
          budget.check();
          if (error instanceof LogsetApiError && (error.status === 409 || error.status === 422) && validationCodes.has(error.code)) {
            throw new ApiError(error.status, error.code, error.message, error.details);
          }
          throw new DeliveryError("UNAVAILABLE");
        }
        budget.check();
        return;
      }
      if (provider === "banner") {
        budget.check();
        try {
          await validateBannerWorkLanguages(createAccountBannerRuntime(env), frame);
        } catch (error) {
          budget.check();
          if (error instanceof BannerApiError && (error.status === 409 || error.status === 422) && validationCodes.has(error.code)) {
            throw new ApiError(error.status, error.code, error.message, error.details);
          }
          if (error instanceof BannerWireError) {
            throw new DeliveryError(error.code);
          }
          throw new DeliveryError("UNAVAILABLE");
        }
        budget.check();
        return;
      }
    }));
  } catch (error) {
    budget.check();
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, error instanceof DeliveryError && error.code === "TIMEOUT" ? "WORK_LANGUAGE_TIMEOUT" : "WORK_LANGUAGE_SERVICE_UNAVAILABLE",
      "作品の言語設定をサービスで確認できませんでした。");
  }
}

const SOURCE_SELECT = `SELECT work.id AS work_id, work.circle_id, work.status AS work_status, circle.status AS circle_status,
  work.primary_locale, work.enabled_locales_json, work.updated_at,
  sync.circle_id AS sync_circle_id, sync.revision, sync.operation_id, sync.primary_locale AS sync_primary_locale,
  sync.locales_json, sync.payload_hash, sync.write_active, sync.banner_ack_revision, sync.logset_ack_revision,
  sync.banner_error_code, sync.logset_error_code
  FROM works work JOIN circles circle ON circle.id = work.circle_id
  LEFT JOIN work_language_sync sync ON sync.work_id = work.id`;
function invalidState(): ApiError {
  return new ApiError(500, "WORK_LANGUAGE_STATE_INVALID", "保存済みの言語設定を確認できませんでした。");
}
async function snapshotFromRow(row: SourceRow | null, scope: { circleId: string; workId: string }, budget: Budget): Promise<SourceSnapshot> {
  budget.check();
  if (!row || row.work_status !== "active") throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  if (row.circle_status !== "active") throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  if (row.circle_id !== scope.circleId || row.work_id !== scope.workId) {
    throw new ApiError(409, "WORK_CIRCLE_MISMATCH", "作品とサークルの対応を確認できませんでした。");
  }
  let languageSettings: WorkLanguageSettings | null;
  try { languageSettings = workLanguagesFromRow(row); } catch { throw invalidState(); }
  if (!Number.isSafeInteger(row.updated_at) || row.updated_at < 0) throw invalidState();
  if (row.revision === null) {
    if (row.sync_circle_id !== null) throw invalidState();
    return { row, languageSettings, frame: null };
  }
  if (!languageSettings || row.sync_circle_id !== scope.circleId || row.write_active !== 0
    || row.sync_primary_locale !== languageSettings.primaryLocale || row.locales_json !== JSON.stringify(languageSettings.locales)) throw invalidState();
  const parsed = applyFrameSchema.safeParse({ protocol: 2, circleId: row.circle_id, workId: row.work_id,
    primaryLocale: languageSettings.primaryLocale, locales: languageSettings.locales, revision: row.revision,
    operationId: row.operation_id, payloadHash: row.payload_hash });
  if (!parsed.success || await workLanguageHash(parsed.data) !== parsed.data.payloadHash) throw invalidState();
  budget.check();
  for (const provider of PROVIDERS) {
    const ack = provider === "banner" ? row.banner_ack_revision : row.logset_ack_revision;
    const error = provider === "banner" ? row.banner_error_code : row.logset_error_code;
    if (ack === null || !Number.isSafeInteger(ack) || ack < 0 || ack > row.revision
      || (ack < row.revision && (!PENDING_CODES.includes(error as PendingCode) || (provider === "logset" && error === "CACHE_PENDING")))) throw invalidState();
  }
  return { row, languageSettings, frame: parsed.data };
}
async function readSource(env: Bindings, scope: { circleId: string; workId: string }, budget: Budget): Promise<SourceSnapshot> {
  budget.check();
  let row: SourceRow | null;
  try { row = await env.DB.prepare(`${SOURCE_SELECT} WHERE work.id = ?`).bind(scope.workId).first<SourceRow>(); }
  catch { budget.check(); throw new ApiError(503, "WORK_LANGUAGE_SCHEMA_REQUIRED", "言語設定の同期を準備中です。"); }
  budget.check();
  return snapshotFromRow(row, scope, budget);
}

export async function readWorkLanguageCurrentInProcess(
  env: Bindings,
  scopeInput: { circleId: string; workId: string },
  deadline: WorkLanguageDeadline,
): Promise<WorkLanguageCurrent> {
  const scope = scopeSchema.parse({ protocol: 2, circleId: scopeInput.circleId, workId: scopeInput.workId });
  const snapshot = await readSource(env, scope, deadline);
  if (!snapshot.languageSettings) {
    return { ...scope, configured: false };
  }
  if (snapshot.frame) {
    return { ...snapshot.frame, configured: true };
  }
  return {
    ...scope,
    ...snapshot.languageSettings,
    revision: 0,
    operationId: null,
    payloadHash: await workLanguageHash({ ...scope, ...snapshot.languageSettings }),
    configured: true,
  };
}

export async function handleWorkLanguageCurrentRequest(env: Bindings, request: Request): Promise<Response> {
  try {
    return await withWorkLanguageDeadline(async (budget) => {
      const scope = scopeSchema.parse(await languageJson(request, budget));
      const snapshot = await readSource(env, scope, budget);
      if (!snapshot.languageSettings) return Response.json({ data: { ...scope, configured: false } });
      const frame = snapshot.frame ?? { ...scope, ...snapshot.languageSettings,
        revision: 0, operationId: null, payloadHash: await workLanguageHash({ ...scope, ...snapshot.languageSettings }) };
      budget.check();
      return Response.json({ data: { ...frame, configured: true } });
    });
  } catch (error) {
    if (error instanceof ApiError) return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status });
    if (error instanceof z.ZodError) return Response.json({ error: { code: "VALIDATION_ERROR", message: "入力内容を確認してください。" } }, { status: 422 });
    return Response.json({ error: { code: "INTERNAL_ERROR", message: "言語設定を確認できませんでした。" } }, { status: 500 });
  }
}

const SAME_HEAD = `work_language_sync.primary_locale = excluded.primary_locale
  AND work_language_sync.locales_json = excluded.locales_json AND work_language_sync.payload_hash = excluded.payload_hash`;

async function commitSettings(env: Bindings, frame: SettingsFrame, audit: Pick<AuditInput, "actorUserId" | "metadata">, budget: Budget): Promise<SourceSnapshot> {
  budget.check();
  const timestamp = now();
  const locales = JSON.stringify(frame.locales);
  const statements = [
    env.DB.prepare(`INSERT INTO work_language_sync
      (work_id, circle_id, revision, operation_id, primary_locale, locales_json, payload_hash, write_active,
       banner_ack_revision, logset_ack_revision, banner_error_code, logset_error_code, last_attempt_at, attempt_count, committed_at)
      SELECT work.id, work.circle_id, 1, ?, ?, ?, ?, 1, 0, 0, 'PENDING', 'PENDING', 0, 0, ?
      FROM works work JOIN circles circle ON circle.id = work.circle_id
      WHERE work.id = ? AND work.circle_id = ? AND work.status = 'active' AND circle.status = 'active'
      ON CONFLICT(work_id) DO UPDATE SET
        revision = CASE WHEN ${SAME_HEAD} THEN work_language_sync.revision ELSE work_language_sync.revision + 1 END,
        operation_id = CASE WHEN ${SAME_HEAD} THEN work_language_sync.operation_id ELSE excluded.operation_id END,
        banner_ack_revision = CASE WHEN ${SAME_HEAD} THEN work_language_sync.banner_ack_revision ELSE 0 END,
        logset_ack_revision = CASE WHEN ${SAME_HEAD} THEN work_language_sync.logset_ack_revision ELSE 0 END,
        banner_error_code = CASE WHEN ${SAME_HEAD} THEN work_language_sync.banner_error_code ELSE 'PENDING' END,
        logset_error_code = CASE WHEN ${SAME_HEAD} THEN work_language_sync.logset_error_code ELSE 'PENDING' END,
        last_attempt_at = CASE WHEN ${SAME_HEAD} THEN work_language_sync.last_attempt_at ELSE 0 END,
        attempt_count = CASE WHEN ${SAME_HEAD} THEN work_language_sync.attempt_count ELSE 0 END,
        committed_at = CASE WHEN ${SAME_HEAD} THEN work_language_sync.committed_at ELSE excluded.committed_at END,
        primary_locale = excluded.primary_locale, locales_json = excluded.locales_json, payload_hash = excluded.payload_hash, write_active = 1
      WHERE work_language_sync.circle_id = excluded.circle_id AND work_language_sync.write_active = 0`)
      .bind(crypto.randomUUID(), frame.primaryLocale, locales, frame.payloadHash, timestamp, frame.workId, frame.circleId),
    env.DB.prepare(`UPDATE works SET primary_locale = ?, enabled_locales_json = ?, updated_at = MAX(updated_at + 1, ?)
      WHERE id = ? AND circle_id = ? AND status = 'active'
        AND EXISTS (SELECT 1 FROM circles WHERE id = works.circle_id AND status = 'active')
        AND EXISTS (SELECT 1 FROM work_language_sync sync WHERE sync.work_id = works.id AND sync.circle_id = works.circle_id
          AND sync.write_active = 1 AND sync.primary_locale = ? AND sync.locales_json = ? AND sync.payload_hash = ?)`)
      .bind(frame.primaryLocale, locales, timestamp, frame.workId, frame.circleId, frame.primaryLocale, locales, frame.payloadHash),
    env.DB.prepare(`INSERT INTO audit_logs (id, actor_user_id, circle_id, action, target_type, target_id, metadata_json, created_at)
      SELECT ?, ?, work.circle_id, 'work.languages_updated', 'work', work.id, ?, ?
      FROM works work JOIN circles circle ON circle.id = work.circle_id
      JOIN work_language_sync sync ON sync.work_id = work.id AND sync.circle_id = work.circle_id
      WHERE work.id = ? AND work.circle_id = ? AND work.status = 'active' AND circle.status = 'active' AND sync.write_active = 1
        AND work.primary_locale = ? AND work.enabled_locales_json = ? AND sync.payload_hash = ?`)
      .bind(crypto.randomUUID(), audit.actorUserId ?? null, JSON.stringify(audit.metadata ?? {}), timestamp,
        frame.workId, frame.circleId, frame.primaryLocale, locales, frame.payloadHash),
    env.DB.prepare(`UPDATE work_language_sync SET write_active = 0
      WHERE work_id = ? AND circle_id = ? AND write_active = 1 AND primary_locale = ? AND locales_json = ? AND payload_hash = ?`)
      .bind(frame.workId, frame.circleId, frame.primaryLocale, locales, frame.payloadHash),
    env.DB.prepare(`${SOURCE_SELECT} WHERE work.id = ?`).bind(frame.workId),
  ];
  let result: D1Result<SourceRow>[];
  try { result = await env.DB.batch<SourceRow>(statements); }
  catch { budget.check(); throw new ApiError(503, "WORK_LANGUAGE_STORAGE_UNAVAILABLE", "言語設定を保存できませんでした。"); }
  budget.check();
  const snapshot = await snapshotFromRow(result[4]?.results[0] ?? null, frame, budget);
  if (!snapshot.frame || !sameBody(snapshot.frame, frame) || result[1]?.meta.changes !== 1 || result[2]?.meta.changes !== 1) throw invalidState();
  return snapshot;
}

const FULL_HEAD_CONDITION = `work_id = ? AND circle_id = ? AND revision = ? AND operation_id = ? AND payload_hash = ?
  AND primary_locale = ? AND locales_json = ? AND write_active = 0
  AND EXISTS (SELECT 1 FROM works work JOIN circles circle ON circle.id = work.circle_id
    WHERE work.id = work_language_sync.work_id AND work.circle_id = work_language_sync.circle_id
      AND work.status = 'active' AND circle.status = 'active'
      AND work.primary_locale = work_language_sync.primary_locale AND work.enabled_locales_json = work_language_sync.locales_json)`;
function frameBindings(frame: ApplyFrame): [string, string, number, string, string, string, string] {
  return [frame.workId, frame.circleId, frame.revision, frame.operationId, frame.payloadHash, frame.primaryLocale, JSON.stringify(frame.locales)];
}
function pendingCode(error: unknown): PendingCode {
  if (error instanceof DeliveryError) return error.code;
  if (error instanceof ApiError && error.code === "WORK_LANGUAGE_TIMEOUT") return "TIMEOUT";
  return "UNAVAILABLE";
}

async function deliverSnapshot(env: Bindings, snapshot: SourceSnapshot, budget: Budget, mode: "pending" | "repairBanner" = "pending"): Promise<void> {
  budget.check();
  const frame = snapshot.frame;
  if (!frame) throw invalidState();
  const attempt = await env.DB.prepare(`UPDATE work_language_sync SET last_attempt_at = ?, attempt_count = attempt_count + 1
    WHERE ${FULL_HEAD_CONDITION}`).bind(now(), ...frameBindings(frame)).run();
  budget.check();
  if (attempt.meta.changes !== 1) return;
  await Promise.all(PROVIDERS.map(async (provider) => {
    if (provider === "logset" && snapshot.row.logset_ack_revision === frame.revision) return;
    if (provider === "banner" && mode === "pending" && snapshot.row.banner_ack_revision === frame.revision) return;
    let code: PendingCode | null;
    try {
      if (provider === "logset") {
        budget.check();
        try {
          const receipt = await applyAccountWorkLanguages(createAccountLogsetRuntime(env), frame, budget);
          budget.check();
          code = receipt.result === "superseded" ? "SUPERSEDED" : null;
        } catch (error) {
          budget.check();
          if (error instanceof LogsetApiError) {
            throw new DeliveryError(error.status === 409 || error.status === 422 ? "CONFLICT" : error.status >= 500 ? "UNAVAILABLE" : "INVALID_RESPONSE");
          }
          throw error;
        }
      } else {
        budget.check();
        try {
          const receipt = await applyBannerWorkLanguages(createAccountBannerRuntime(env), frame);
          budget.check();
          if (receipt.result === "superseded") code = "SUPERSEDED";
          else code = receipt.cachePending ? "CACHE_PENDING" : null;
        } catch (error) {
          budget.check();
          if (error instanceof BannerApiError) {
            throw new DeliveryError(error.status === 409 || error.status === 422 ? "CONFLICT" : error.status >= 500 ? "UNAVAILABLE" : "INVALID_RESPONSE");
          }
          if (error instanceof BannerWireError) {
            throw new DeliveryError(error.code);
          }
          throw error;
        }
      }
    } catch (error) { budget.check(); code = pendingCode(error); }
    budget.check();
    const ack = provider === "banner" ? "banner_ack_revision" : "logset_ack_revision";
    const cause = provider === "banner" ? "banner_error_code" : "logset_error_code";
    await env.DB.prepare(code === null
      ? `UPDATE work_language_sync SET ${ack} = revision, ${cause} = NULL WHERE ${FULL_HEAD_CONDITION}`
      : `UPDATE work_language_sync SET ${cause} = ? WHERE ${FULL_HEAD_CONDITION} AND ${ack} < revision`)
      .bind(...(code === null ? [] : [code]), ...frameBindings(frame)).run();
    budget.check();
  }));
  budget.check();
}

function publicResult(snapshot: SourceSnapshot): PublicResult {
  if (!snapshot.languageSettings || !snapshot.frame) throw invalidState();
  const frame = snapshot.frame;
  const pendingProviders = PROVIDERS.filter((provider) => (provider === "banner" ? snapshot.row.banner_ack_revision : snapshot.row.logset_ack_revision) !== frame.revision);
  const failures = pendingProviders.map((service) => ({ service,
    code: z.enum(PENDING_CODES).parse(service === "banner" ? snapshot.row.banner_error_code : snapshot.row.logset_error_code) }));
  return { languageSettings: snapshot.languageSettings, updatedAt: snapshot.row.updated_at, synchronization: {
    protocol: 2, circleId: frame.circleId, workId: frame.workId, revision: frame.revision, operationId: frame.operationId,
    payloadHash: frame.payloadHash, status: pendingProviders.length ? "pending" : "complete", pendingProviders, failures,
  } };
}

export async function setWorkLanguageSettings(env: Bindings, input: { circleId: string; workId: string } & WorkLanguageSettings,
  context: Pick<AuditInput, "actorUserId" | "metadata"> & { authorize(): Promise<unknown> }): Promise<PublicResult> {
  return withWorkLanguageDeadline(async (budget) => {
    const scope = scopeSchema.parse({ protocol: 2, circleId: input.circleId, workId: input.workId });
    const settings = workLanguageSettingsSchema.parse({ primaryLocale: input.primaryLocale, locales: input.locales });
    const before = await readSource(env, scope, budget);
    const frame = { ...scope, ...settings, payloadHash: await workLanguageHash({ ...scope, ...settings }) };
    budget.check();
    await validateProviders(env, frame, budget);
    budget.check();
    await context.authorize();
    budget.check();
    const restore = await fenceWorkLanguages(createAccountBannerRuntime(env), frame, before.languageSettings)
      .catch(error => {
        if (error instanceof BannerApiError) throw new ApiError(error.status, error.code, error.message, error.details);
        throw new ApiError(503, "WORK_LANGUAGE_SERVICE_UNAVAILABLE", "作品の言語設定をサービスで確認できませんでした。");
      });
    let frozen: SourceSnapshot;
    try {
      budget.check();
      frozen = await commitSettings(env, frame, context, budget);
    } catch (error) {
      try {
        const latest = await withWorkLanguageDeadline(active => readSource(env, scope, active));
        if (latest.row.revision === before.row.revision && latest.row.operation_id === before.row.operation_id) await restore();
      } catch {
        console.error(JSON.stringify({ message: "work language fence restore failed", workId: scope.workId }));
      }
      throw error;
    }
    await deliverSnapshot(env, frozen, budget, "repairBanner");
    budget.check();
    return publicResult(await readSource(env, scope, budget));
  });
}

export async function syncCreatedWorkLanguages(env: Bindings, scope: { circleId: string; workId: string }): Promise<void> {
  try {
    await withWorkLanguageDeadline(async (budget) => {
      const snapshot = await readSource(env, scope, budget);
      if (!snapshot.frame) return;
      await deliverSnapshot(env, snapshot, budget);
    });
  } catch (error) {
    console.error(JSON.stringify({
      message: "initial work language sync deferred",
      workId: scope.workId,
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

const initializeWorkLanguagesSchema = z.object({
  userId: z.uuid(),
  accountSessionId: z.uuid(),
  circleId: z.uuid(),
  workId: z.uuid(),
  primaryLocale: workLanguageSettingsSchema.shape.primaryLocale.optional(),
  locales: z.array(workLanguageSettingsSchema.shape.primaryLocale).max(20).optional(),
}).strict();

export async function handleWorkLanguageInitializeRequest(
  env: Bindings,
  request: Request,
  source: Provider,
  defer?: (operation: Promise<unknown>) => void,
): Promise<Response> {
  try {
    const raw = await withWorkLanguageDeadline(async (budget) => languageJson(request, budget));
    const input = initializeWorkLanguagesSchema.parse(raw);
    await verifyInternalSession(env, { userId: input.userId, accountSessionId: input.accountSessionId }, defer);
    await requirePermissionForUser(env.DB, input.userId, input.circleId, "work.update");

    const rawLocales = input.locales && input.locales.length > 0
      ? input.locales
      : [input.primaryLocale ?? "ja"];
    const settings = workLanguageSettingsSchema.parse({
      primaryLocale: input.primaryLocale ?? rawLocales[0]!,
      locales: rawLocales,
    });

    const existing = await withWorkLanguageDeadline(async (budget) =>
      readSource(env, { circleId: input.circleId, workId: input.workId }, budget),
    );
    if (existing.languageSettings !== null) {
      throw new ApiError(409, "WORK_LANGUAGES_ALREADY_CONFIGURED", "この作品の言語設定はすでに登録されています。");
    }

    const result = await setWorkLanguageSettings(
      env,
      { circleId: input.circleId, workId: input.workId, ...settings },
      {
        actorUserId: input.userId,
        metadata: { source },
        authorize: () => requirePermissionForUser(env.DB, input.userId, input.circleId, "work.update"),
      },
    );
    return Response.json({ data: result });
  } catch (error) {
    if (error instanceof ApiError) {
      return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status });
    }
    if (error instanceof z.ZodError) {
      return Response.json({ error: { code: "VALIDATION_ERROR", message: "入力内容を確認してください。" } }, { status: 422 });
    }
    return Response.json({ error: { code: "INTERNAL_ERROR", message: "言語設定を初期化できませんでした。" } }, { status: 500 });
  }
}

export async function retryWorkLanguageSynchronization(env: Bindings): Promise<{ attempted: number; complete: number; pending: number }> {
  const result = { attempted: 0, complete: 0, pending: 0 };
  try {
    await withWorkLanguageDeadline(async (budget) => {
      const rows = await env.DB.prepare(`${SOURCE_SELECT}
        WHERE work.status = 'active' AND circle.status = 'active' AND sync.write_active = 0
          AND (sync.banner_ack_revision < sync.revision OR sync.logset_ack_revision < sync.revision)
        ORDER BY sync.last_attempt_at, sync.work_id LIMIT 10`).all<SourceRow>();
      budget.check();
      for (const row of rows.results) {
        budget.check();
        const scope = { circleId: row.circle_id, workId: row.work_id };
        try {
          const snapshot = await snapshotFromRow(row, scope, budget);
          result.attempted++;
          await deliverSnapshot(env, snapshot, budget);
          const latest = await readSource(env, scope, budget);
          if (publicResult(latest).synchronization.status === "complete") result.complete++;
          else result.pending++;
        } catch {
          budget.check();
          result.pending++;
        }
      }
    });
  } catch {
    console.error(JSON.stringify({ message: "work language synchronization incomplete" }));
  }
  return result;
}
