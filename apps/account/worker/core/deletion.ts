import { circlePurgeNotificationStatements, deliverServiceDeletionNotifications } from "./service-deletion-notifications";
import type { Bindings } from "../types";
import { now } from "./crypto";
import { deleteMediaObjects } from "./media";

const RETENTION_DAYS = 30;
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60_000;
const CLEANUP_RETRY_MS = 60_000;
const CLEANUP_BATCH_SIZE = 25;
const CLEANUP_TIMEOUT_MS = 10_000;
const MEDIA_DELETE_BATCH_SIZE = 1_000;

type DeletionRequest = { id: string; deletion_requested_at: number };
type CleanupJob = { subject_type: "circle" | "user"; subject_id: string };

function expiredDeletionCondition(table: "circles" | "users"): string {
  return `${table}.id = ? AND ${table}.status = 'deletion_requested'
    AND ${table}.deletion_requested_at = ? AND ${table}.deletion_requested_at <= ?`;
}

async function deleteMedia(env: Bindings, keys: Array<string | null>): Promise<void> {
  await deleteMediaObjects(env, keys);
}

async function purgeCircle(env: Bindings, circle: DeletionRequest, cutoff: number): Promise<number> {
  const condition = expiredDeletionCondition("circles");
  const bindings = [circle.id, circle.deletion_requested_at, cutoff];
  const current = now();
  const results = await env.DB.batch<{ id: string }>([
    env.DB.prepare(
      `INSERT INTO deletion_cleanup_jobs (subject_type, subject_id, created_at, next_attempt_at)
       SELECT 'circle', id, ?, ? FROM circles WHERE ${condition}`,
    ).bind(current, current, ...bindings),
    env.DB.prepare(
      `INSERT INTO deletion_cleanup_media (subject_type, subject_id, media_key)
       SELECT 'circle', circles.id, circles.icon_key FROM circles
       WHERE ${condition} AND circles.icon_key IS NOT NULL AND circles.icon_key <> ''
       UNION
       SELECT 'circle', circles.id, works.icon_key FROM circles
       JOIN works ON works.circle_id = circles.id
       WHERE ${condition} AND works.icon_key IS NOT NULL AND works.icon_key <> ''`,
    ).bind(...bindings, ...bindings),
    ...circlePurgeNotificationStatements(env.DB, condition, bindings, current),
    env.DB.prepare(`DELETE FROM circles WHERE ${condition} RETURNING id`).bind(...bindings),
  ]);
  return results.at(-1)!.results.length;
}

async function purgeUser(env: Bindings, user: DeletionRequest, cutoff: number): Promise<number> {
  const condition = expiredDeletionCondition("users");
  const bindings = [user.id, user.deletion_requested_at, cutoff];
  const current = now();
  const results = await env.DB.batch<{ id: string }>([
    env.DB.prepare(
      `INSERT INTO deletion_cleanup_jobs (subject_type, subject_id, created_at, next_attempt_at)
       SELECT 'user', id, ?, ? FROM users WHERE ${condition}`,
    ).bind(current, current, ...bindings),
    env.DB.prepare(
      `INSERT INTO deletion_cleanup_media (subject_type, subject_id, media_key)
       SELECT 'user', id, avatar_key FROM users
       WHERE ${condition} AND avatar_key IS NOT NULL AND avatar_key <> ''`,
    ).bind(...bindings),
    env.DB.prepare(
      `DELETE FROM signup_requests WHERE email IN (
         SELECT email FROM users WHERE ${condition}
       )`,
    ).bind(...bindings),
    env.DB.prepare(
      `DELETE FROM invitations WHERE created_by = ?
       AND EXISTS (SELECT 1 FROM users WHERE ${condition})`,
    ).bind(user.id, ...bindings),
    env.DB.prepare(`DELETE FROM users WHERE ${condition} RETURNING id`).bind(...bindings),
  ]);
  return results[4]!.results.length;
}

async function cleanUpDeletedSubject(env: Bindings, job: CleanupJob): Promise<void> {
  let expired = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      expired = true;
      reject(new Error("DELETION_CLEANUP_TIMEOUT"));
    }, CLEANUP_TIMEOUT_MS);
  });
  const assertWithinDeadline = (): void => {
    if (expired) throw new Error("DELETION_CLEANUP_TIMEOUT");
  };
  const cleanUp = async (): Promise<void> => {
    if (job.subject_type === "user") {
      let cursor: string | undefined;
      do {
        const page = await env.OAUTH_PROVIDER.listUserGrants(job.subject_id, {
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        assertWithinDeadline();
        await Promise.all(page.items.map((grant) => env.OAUTH_PROVIDER.revokeGrant(grant.id, job.subject_id)));
        assertWithinDeadline();
        cursor = page.cursor;
      } while (cursor);
    }
    assertWithinDeadline();
    // R2は1回1000キーまで。完了したページを記録し、期限切れでも次回は残りから進める。
    let afterKey = "";
    for (;;) {
      const media = await env.DB.prepare(
        `SELECT media_key FROM deletion_cleanup_media
         WHERE subject_type = ? AND subject_id = ? AND media_key > ?
         ORDER BY media_key LIMIT ?`,
      ).bind(job.subject_type, job.subject_id, afterKey, MEDIA_DELETE_BATCH_SIZE).all<{ media_key: string }>();
      assertWithinDeadline();
      if (media.results.length === 0) break;
      await deleteMedia(env, media.results.map((row) => row.media_key));
      assertWithinDeadline();
      afterKey = media.results[media.results.length - 1]!.media_key;
      await env.DB.prepare(
        `DELETE FROM deletion_cleanup_media
         WHERE subject_type = ? AND subject_id = ? AND media_key <= ?`,
      ).bind(job.subject_type, job.subject_id, afterKey).run();
      assertWithinDeadline();
    }
    await env.DB.prepare(
      "DELETE FROM deletion_cleanup_jobs WHERE subject_type = ? AND subject_id = ?",
    ).bind(job.subject_type, job.subject_id).run();
  };
  try {
    await Promise.race([cleanUp(), deadline]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

async function cleanUpDeletedSubjects(env: Bindings): Promise<void> {
  const jobs = await env.DB.prepare(
    `SELECT subject_type, subject_id FROM deletion_cleanup_jobs
     WHERE next_attempt_at <= ? ORDER BY next_attempt_at, created_at LIMIT ?`,
  ).bind(now(), CLEANUP_BATCH_SIZE).all<CleanupJob>();
  for (const job of jobs.results) {
    try {
      await cleanUpDeletedSubject(env, job);
    } catch (error) {
      console.error(JSON.stringify({
        message: "account deletion cleanup failed",
        subjectType: job.subject_type,
        subjectId: job.subject_id,
        error: String(error),
      }));
      await env.DB.prepare(
        `UPDATE deletion_cleanup_jobs SET attempts = attempts + 1, next_attempt_at = ?
         WHERE subject_type = ? AND subject_id = ?`,
      ).bind(now() + CLEANUP_RETRY_MS, job.subject_type, job.subject_id).run();
    }
  }
}

export async function revokeUserGrants(env: Bindings, userId: string): Promise<void> {
  const grantIds: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.OAUTH_PROVIDER.listUserGrants(userId, {
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    grantIds.push(...page.items.map((grant) => grant.id));
    cursor = page.cursor;
  } while (cursor);
  await Promise.all(grantIds.map((grantId) => env.OAUTH_PROVIDER.revokeGrant(grantId, userId)));
}

export async function purgeExpiredDeletionRequests(env: Bindings): Promise<{
  circlesDeleted: number;
  usersDeleted: number;
  circlesFailed: number;
  usersFailed: number;
}> {
  await cleanUpDeletedSubjects(env);
  const cutoff = now() - RETENTION_MS;
  const circles = await env.DB.prepare(
    `SELECT id, deletion_requested_at FROM circles
     WHERE status = 'deletion_requested'
       AND deletion_requested_at IS NOT NULL
       AND deletion_requested_at <= ?
     ORDER BY deletion_requested_at
     LIMIT 25`,
  ).bind(cutoff).all<DeletionRequest>();
  let circlesDeleted = 0;
  let circlesFailed = 0;
  for (const circle of circles.results) {
    try {
      circlesDeleted += await purgeCircle(env, circle, cutoff);
    } catch {
      circlesFailed += 1;
      console.error(JSON.stringify({ message: "account deletion failed", subjectType: "circle" }));
    }
  }

  if (circlesDeleted > 0) await deliverServiceDeletionNotifications(env);

  const users = await env.DB.prepare(
    `SELECT id, deletion_requested_at FROM users
     WHERE status = 'deletion_requested'
       AND deletion_requested_at IS NOT NULL
       AND deletion_requested_at <= ?
     ORDER BY deletion_requested_at
     LIMIT 25`,
  ).bind(cutoff).all<DeletionRequest>();
  let usersDeleted = 0;
  let usersFailed = 0;
  for (const user of users.results) {
    try {
      usersDeleted += await purgeUser(env, user, cutoff);
    } catch {
      usersFailed += 1;
      console.error(JSON.stringify({ message: "account deletion failed", subjectType: "user" }));
    }
  }
  await cleanUpDeletedSubjects(env);
  return { circlesDeleted, usersDeleted, circlesFailed, usersFailed };
}

export const ACCOUNT_DELETION_RETENTION_DAYS = RETENTION_DAYS;

export async function revokeAllUserAccess(env: Bindings, userId: string): Promise<{ revoked: true; count: number }> {
  await revokeUserGrants(env, userId);
  const current = now();
  const results = await env.DB.batch([
    env.DB.prepare("UPDATE circle_integration_user_grants SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(current, userId),
    env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(current, userId),
  ]);
  return { revoked: true, count: results[1]!.meta.changes };
}

export async function accountDeletionBlockers(
  db: D1Database,
  userId: string,
): Promise<Array<{ id: string; name: string }>> {
  const blockers = await db.prepare(
    `SELECT c.id, c.name
     FROM circles c JOIN circle_members mine ON mine.circle_id = c.id
     WHERE mine.user_id = ? AND mine.role IN ('owner', 'admin')
       AND c.status = 'active'
       AND EXISTS (
         SELECT 1 FROM circle_members member
         JOIN users member_user ON member_user.id = member.user_id AND member_user.status = 'active'
         WHERE member.circle_id = c.id AND member.user_id <> ?
       )
       AND NOT EXISTS (
         SELECT 1 FROM circle_members other
         JOIN users other_user ON other_user.id = other.user_id AND other_user.status = 'active'
         WHERE other.circle_id = c.id AND other.user_id <> ? AND other.role IN ('owner', 'admin')
       )`,
  ).bind(userId, userId, userId).all<{ id: string; name: string }>();
  return blockers.results;
}
