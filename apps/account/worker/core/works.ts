import type { Bindings } from "../types";
import { versionedMediaUrl } from "../../shared/media";
import type { WorkLanguageSettings } from "../../shared/work-languages";
import type { CircleOperationContext } from "./circle-operations";
import { now } from "./crypto";
import { audit, auditStatements } from "./db";
import { ApiError } from "./http";
import { replaceMediaObject, type DeferOperation, type MediaUpload } from "./media";
import { deliverServiceDeletionNotifications, workDeletionNotificationStatements } from "./service-deletion-notifications";
import { syncCreatedWorkLanguages, workLanguageHash } from "./work-language-sync";
import { workLanguageSettingsSchema } from "./work-languages";

const DEFAULT_WORK_LANGUAGE_SETTINGS: WorkLanguageSettings = {
  primaryLocale: "ja",
  locales: ["ja"],
};

export function resolveInitialWorkLanguages(input: {
  primaryLocale?: string;
  locales?: readonly string[];
}): WorkLanguageSettings {
  const hasLocales = input.locales !== undefined && input.locales.length > 0;
  if (!hasLocales && input.primaryLocale === undefined) {
    return DEFAULT_WORK_LANGUAGE_SETTINGS;
  }
  const locales = hasLocales ? [...input.locales!] : [input.primaryLocale!];
  const primaryLocale = input.primaryLocale ?? locales[0]!;
  return workLanguageSettingsSchema.parse({ primaryLocale, locales });
}

export async function createWork(
  env: Bindings,
  { circleId, actor }: CircleOperationContext,
  input: { name: string; primaryLocale?: string; locales?: readonly string[] },
  options: { updateWorkContext?: boolean; defer?: DeferOperation } = {},
) {
  const workId = crypto.randomUUID();
  const current = now();
  const languageSettings = resolveInitialWorkLanguages(input);
  const localesJson = JSON.stringify(languageSettings.locales);
  const operationId = crypto.randomUUID();
  const payloadHash = await workLanguageHash({
    circleId,
    workId,
    primaryLocale: languageSettings.primaryLocale,
    locales: languageSettings.locales,
  });

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO works (id, circle_id, name, status, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?)`,
    ).bind(workId, circleId, input.name, current, current),
    env.DB.prepare(
      `INSERT INTO work_language_sync
        (work_id, circle_id, revision, operation_id, primary_locale, locales_json, payload_hash, write_active,
         banner_ack_revision, logset_ack_revision, banner_error_code, logset_error_code, last_attempt_at, attempt_count, committed_at)
       VALUES (?, ?, 1, ?, ?, ?, ?, 1, 0, 0, 'PENDING', 'PENDING', 0, 0, ?)`,
    ).bind(workId, circleId, operationId, languageSettings.primaryLocale, localesJson, payloadHash, current),
    env.DB.prepare(
      `UPDATE works
       SET primary_locale = ?, enabled_locales_json = ?, updated_at = ?
       WHERE id = ? AND circle_id = ? AND status = 'active'`,
    ).bind(languageSettings.primaryLocale, localesJson, current, workId, circleId),
    env.DB.prepare(
      `UPDATE work_language_sync
       SET write_active = 0
       WHERE work_id = ? AND circle_id = ? AND write_active = 1`,
    ).bind(workId, circleId),
  ];

  if (options.updateWorkContext && actor.userId) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO account_work_contexts (user_id, circle_id, work_id, revision, updated_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           circle_id = excluded.circle_id,
           work_id = excluded.work_id,
           revision = account_work_contexts.revision + 1,
           updated_at = excluded.updated_at`,
      ).bind(actor.userId, circleId, workId, current),
    );
  }

  statements.push(...auditStatements(env.DB, [{
    actorUserId: actor.userId,
    circleId,
    action: "work.created",
    targetType: "work",
    targetId: workId,
    metadata: { ...actor.auditMetadata, primaryLocale: languageSettings.primaryLocale, locales: languageSettings.locales },
  }]));
  await env.DB.batch(statements);
  if (options.defer) {
    options.defer(syncCreatedWorkLanguages(env, { circleId, workId }));
  }
  return { id: workId, languageSettings };
}

export async function updateWork(env: Bindings, { circleId, actor }: CircleOperationContext, input: { workId: string; name: string }) {
  const result = await env.DB.prepare(
    `UPDATE works SET name = ?, updated_at = ?
     WHERE id = ? AND circle_id = ? AND status = 'active'`,
  ).bind(input.name, now(), input.workId, circleId).run();
  if (result.meta.changes === 0) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  await audit(env.DB, { actorUserId: actor.userId, circleId, action: "work.updated", targetType: "work", targetId: input.workId, metadata: actor.auditMetadata });
  return { updated: true };
}

export async function setWorkIcon(
  env: Bindings, { circleId }: CircleOperationContext, workId: string,
  readImage: () => MediaUpload, defer?: DeferOperation,
) {
  const work = await env.DB.prepare(
    "SELECT icon_key FROM works WHERE id = ? AND circle_id = ? AND status = 'active'",
  ).bind(workId, circleId).first<{ icon_key: string | null }>();
  if (!work) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  const image = readImage();
  const key = `works/${workId}/${crypto.randomUUID()}`;
  const updatedAt = now();
  await replaceMediaObject(env, {
    ...image, key, previousKey: work.icon_key, customMetadata: { circleId, workId, kind: "work-icon" },
  }, () => env.DB.prepare("UPDATE works SET icon_key = ?, updated_at = ? WHERE id = ?")
    .bind(key, updatedAt, workId).run(), defer);
  return { iconUrl: versionedMediaUrl(`/api/v1/circles/${circleId}/works/${workId}/icon`, updatedAt) };
}

export async function deleteWork(
  env: Bindings, { circleId, actor }: CircleOperationContext, input: { workId: string }, defer?: DeferOperation,
) {
  const { workId } = input;
  const current = now();
  const [result] = await env.DB.batch([
    env.DB.prepare(
      "UPDATE works SET status = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ? AND circle_id = ? AND status = 'active'",
    ).bind(current, current, workId, circleId),
    ...workDeletionNotificationStatements(env.DB, { circleId, workId, occurredAt: current }),
  ]);
  if (result!.meta.changes === 0) throw new ApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
  const delivery = deliverServiceDeletionNotifications(env, { subjectIds: [workId] });
  if (defer) defer(delivery);
  else await delivery;
  await audit(env.DB, { actorUserId: actor.userId, circleId, action: "work.deleted", targetType: "work", targetId: workId, metadata: actor.auditMetadata });
  return { deleted: true };
}
