import { bannerAccountDeletionSchema, deleteBannerAccountTarget } from "@service-arito/banner-core/worker";
import { accountDeletionSchema as clipAccountDeletionSchema, deleteAccountDeletedData as deleteClipAccountDeletedData } from "@service-arito/clip-core/worker";
import { applyCircleLifecycle as applyLi1CircleLifecycle, detachDeletedWork as detachLi1DeletedWork } from "@service-arito/li1-core/worker";
import { accountDeletionSchema, deleteAccountDeletedData } from "@service-arito/logset-core/worker";
import type { Bindings } from "../types";
import { now } from "./crypto";
import { createAccountBannerRuntime } from "./banner-runtime";
import { createAccountClipEnv } from "./clip-runtime";
import { createAccountLi1Runtime } from "./li1-runtime";
import { createAccountLogsetRuntime } from "./logset-runtime";


export type DeletionNotificationService = "li1" | "banner" | "logset" | "clip";
export type DeletionNotificationType = "circle.deleted" | "work.deleted";

const TARGETS: Record<DeletionNotificationType, readonly DeletionNotificationService[]> = {
  "circle.deleted": ["li1", "banner", "logset", "clip"],
  "work.deleted": ["li1", "banner", "logset", "clip"],
};

const CLAIM_LEASE_MS = 5 * 60_000;
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 6 * 60 * 60_000;
const STUCK_ATTEMPTS = 10;
const DELIVERY_BATCH_SIZE = 25;
const DELIVERY_CONCURRENCY = 3;
const DELIVERED_RETENTION_MS = 30 * 24 * 60 * 60_000;

type NotificationRow = {
  service: DeletionNotificationService;
  type: DeletionNotificationType;
  subject_id: string;
  circle_id: string;
  work_id: string | null;
  occurred_at: number;
  attempts: number;
};

export function circleDeletionNotificationStatements(
  db: D1Database,
  input: { circleId: string; occurredAt: number },
): D1PreparedStatement[] {
  return TARGETS["circle.deleted"].map((service) => db.prepare(
    `INSERT OR IGNORE INTO service_deletion_notifications
      (service, type, subject_id, circle_id, work_id, occurred_at, next_attempt_at)
     SELECT '${service}', 'circle.deleted', circle.id, circle.id, NULL, circle.deletion_requested_at, circle.deletion_requested_at
     FROM circles circle
     WHERE circle.id = ? AND circle.status = 'deletion_requested' AND circle.deletion_requested_at = ?`,
  ).bind(input.circleId, input.occurredAt));
}

export function memberCircleDeletionNotificationStatements(
  db: D1Database,
  input: { userId: string; occurredAt: number },
): D1PreparedStatement[] {
  return TARGETS["circle.deleted"].map((service) => db.prepare(
    `INSERT OR IGNORE INTO service_deletion_notifications
      (service, type, subject_id, circle_id, work_id, occurred_at, next_attempt_at)
     SELECT '${service}', 'circle.deleted', circle.id, circle.id, NULL, circle.deletion_requested_at, circle.deletion_requested_at
     FROM circles circle
     JOIN circle_members membership ON membership.circle_id = circle.id AND membership.user_id = ?
     WHERE circle.status = 'deletion_requested' AND circle.deletion_requested_at = ?`,
  ).bind(input.userId, input.occurredAt));
}

export function workDeletionNotificationStatements(
  db: D1Database,
  input: { circleId: string; workId: string; occurredAt: number },
): D1PreparedStatement[] {
  return TARGETS["work.deleted"].map((service) => db.prepare(
    `INSERT OR IGNORE INTO service_deletion_notifications
      (service, type, subject_id, circle_id, work_id, occurred_at, next_attempt_at)
     SELECT '${service}', 'work.deleted', work.id, work.circle_id, work.id, work.deleted_at, work.deleted_at
     FROM works work
     WHERE work.id = ? AND work.circle_id = ? AND work.status = 'deleted' AND work.deleted_at = ?`,
  ).bind(input.workId, input.circleId, input.occurredAt));
}

function retryDelay(attempts: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS);
}

async function deliver(env: Bindings, row: NotificationRow): Promise<string | null> {
  if (row.service === "logset") {
    try {
      const input = accountDeletionSchema.parse({
        type: row.type,
        circleId: row.circle_id,
        workId: row.work_id,
        occurredAt: row.occurred_at,
      });
      await deleteAccountDeletedData(createAccountLogsetRuntime(env), input);
      return null;
    } catch (error) {
      return `in-process failed: ${error instanceof Error ? error.message : "DELIVERY_FAILED"}`;
    }
  }
  if (row.service === "banner") {
    try {
      const input = bannerAccountDeletionSchema.parse({
        type: row.type,
        circleId: row.circle_id,
        workId: row.work_id,
        occurredAt: row.occurred_at,
      });
      await deleteBannerAccountTarget(createAccountBannerRuntime(env), input);
      return null;
    } catch (error) {
      return `in-process failed: ${error instanceof Error ? error.message : "DELIVERY_FAILED"}`;
    }
  }
  if (row.service === "li1") {
    try {
      if (row.type === "circle.deleted") {
        await applyLi1CircleLifecycle(createAccountLi1Runtime(env), { circleId: row.circle_id, event: "deleted" });
      } else if (row.work_id) {
        await detachLi1DeletedWork(env.LI1_DB, { circleId: row.circle_id, workId: row.work_id });
      }
      return null;
    } catch (error) {
      return `in-process failed: ${error instanceof Error ? error.message : "DELIVERY_FAILED"}`;
    }
  }
  try {
    const input = clipAccountDeletionSchema.parse({
      type: row.type,
      circleId: row.circle_id,
      workId: row.work_id,
      occurredAt: row.occurred_at,
    });
    await deleteClipAccountDeletedData(createAccountClipEnv(env), input);
    return null;
  } catch (error) {
    return `in-process failed: ${error instanceof Error ? error.message : "DELIVERY_FAILED"}`;
  }
}

export async function deliverServiceDeletionNotifications(
  env: Bindings,
  filter?: { subjectIds: readonly string[] },
): Promise<{ delivered: number; failed: number }> {
  const current = now();
  const subjectFilter = filter
    ? ` AND subject_id IN (${filter.subjectIds.map(() => "?").join(", ")})`
    : "";
  if (filter && filter.subjectIds.length === 0) return { delivered: 0, failed: 0 };
  const claimed = await env.DB.prepare(
    `UPDATE service_deletion_notifications
     SET next_attempt_at = ?
     WHERE rowid IN (
       SELECT rowid FROM service_deletion_notifications
       WHERE delivered_at IS NULL AND next_attempt_at <= ?${subjectFilter}
       ORDER BY next_attempt_at
       LIMIT ${DELIVERY_BATCH_SIZE}
     )
     RETURNING service, type, subject_id, circle_id, work_id, occurred_at, attempts`,
  ).bind(current + CLAIM_LEASE_MS, current, ...(filter?.subjectIds ?? [])).all<NotificationRow>();

  let delivered = 0;
  let failed = 0;
  for (let offset = 0; offset < claimed.results.length; offset += DELIVERY_CONCURRENCY) {
    await Promise.all(claimed.results.slice(offset, offset + DELIVERY_CONCURRENCY).map(async (row) => {
      const error = await deliver(env, row);
      const attemptedAt = now();
      const attempts = row.attempts + 1;
      if (error === null) {
        await env.DB.prepare(
          `UPDATE service_deletion_notifications
           SET delivered_at = ?, last_attempt_at = ?, attempts = ?, last_error = NULL
           WHERE service = ? AND type = ? AND subject_id = ?`,
        ).bind(attemptedAt, attemptedAt, attempts, row.service, row.type, row.subject_id).run();
        delivered += 1;
        return;
      }
      failed += 1;
      await env.DB.prepare(
        `UPDATE service_deletion_notifications
         SET attempts = ?, last_attempt_at = ?, last_error = ?, next_attempt_at = ?
         WHERE service = ? AND type = ? AND subject_id = ? AND delivered_at IS NULL`,
      ).bind(
        attempts,
        attemptedAt,
        error,
        attemptedAt + retryDelay(attempts),
        row.service,
        row.type,
        row.subject_id,
      ).run();
      console.error(JSON.stringify({
        message: attempts >= STUCK_ATTEMPTS
          ? "service_deletion_notification_stuck"
          : "service_deletion_notification_failed",
        service: row.service,
        type: row.type,
        circleId: row.circle_id,
        workId: row.work_id,
        attempts,
        error,
    }));
    }));
  }
  return { delivered, failed };
}

export async function retryServiceDeletionNotifications(env: Bindings): Promise<{ delivered: number; failed: number }> {
  let delivered = 0;
  let failed = 0;
  while (true) {
    const result = await deliverServiceDeletionNotifications(env);
    delivered += result.delivered;
    failed += result.failed;
    if (result.delivered === 0) break;
  }
  return { delivered, failed };
}

export async function purgeDeliveredServiceDeletionNotifications(db: D1Database): Promise<{ deleted: number }> {
  const result = await db.prepare(
    "DELETE FROM service_deletion_notifications WHERE delivered_at IS NOT NULL AND delivered_at <= ?",
  ).bind(now() - DELIVERED_RETENTION_MS).run();
  return { deleted: result.meta.changes };
}
