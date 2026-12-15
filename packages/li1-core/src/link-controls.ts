import { now } from "./crypto";
import { retryIdempotentD1Operation } from "./d1-retry";
import { Li1ApiError } from "./http";
import { linkCacheTag, queuePurge } from "./link-cache";
import {
  assertWorkScopeForExisting, auditLink, auditableUrl, circleWithPermission, existingLink, managedLink, normalizeDestinationUrl, operationKey,
  type LinkRow, type ManagedLink,
} from "./links";
import type { Li1AuthorizationContext, Li1Runtime } from "./runtime";

export async function setLinkPaused(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: { linkId: string; paused: boolean },
): Promise<ManagedLink> {
  const existing = await existingLink(runtime.db, input.linkId);
  const circle = circleWithPermission(authorization, existing.circle_id, "link.update");
  assertWorkScopeForExisting(circle, existing);
  await runtime.limitOperation(operationKey(authorization, existing.circle_id));
  if (!input.paused && existing.suspended === 1) {
    throw new Li1ApiError(409, "LINK_SUSPENDED", "運営者が転送を止めているため、再開できません。");
  }
  if ((existing.paused_at !== null) === input.paused) return managedLink(existing, authorization, runtime.shortOrigin);
  const updatedAt = now();
  const pausedAt = input.paused ? updatedAt : null;
  await runtime.db.batch([
    runtime.db.prepare("UPDATE links SET paused_at = ?, updated_at = ? WHERE id = ?").bind(pausedAt, updatedAt, existing.id),
    auditLink(runtime.db, authorization.account.id, existing, input.paused ? "pause" : "resume"),
    queuePurge(runtime.db, [linkCacheTag(existing.code)]),
  ]);
  runtime.flushPublicCachePurges();
  return managedLink({ ...existing, paused_at: pausedAt, updated_at: updatedAt }, authorization, runtime.shortOrigin);
}

const SCHEDULE_HORIZON_MS = 366 * 24 * 60 * 60 * 1000;

const scheduleValue = (schedule: { switchAt: number; revertAt: number | null }) =>
  JSON.stringify({ switchAt: schedule.switchAt, revertAt: schedule.revertAt });

export async function setLinkSchedule(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: { linkId: string; destinationUrl: string; switchAt: number; revertAt: number | null },
): Promise<ManagedLink> {
  const existing = await existingLink(runtime.db, input.linkId);
  const circle = circleWithPermission(authorization, existing.circle_id, "link.update");
  assertWorkScopeForExisting(circle, existing);
  await runtime.limitOperation(operationKey(authorization, existing.circle_id));
  if (existing.suspended === 1) {
    throw new Li1ApiError(409, "LINK_SUSPENDED", "運営者が転送を止めているリンクには、切替を予約できません。");
  }
  const destinationUrl = normalizeDestinationUrl(input.destinationUrl);
  const current = now();
  if (input.switchAt <= current) throw new Li1ApiError(422, "INVALID_SCHEDULE", "切替日時には今より後の日時を指定してください。");
  if (input.switchAt > current + SCHEDULE_HORIZON_MS) throw new Li1ApiError(422, "INVALID_SCHEDULE", "切替日時は1年以内で指定してください。");
  if (input.revertAt !== null && input.revertAt <= input.switchAt) {
    throw new Li1ApiError(422, "INVALID_SCHEDULE", "元に戻す日時は切替日時より後にしてください。");
  }
  if (input.revertAt !== null && input.revertAt > input.switchAt + SCHEDULE_HORIZON_MS) {
    throw new Li1ApiError(422, "INVALID_SCHEDULE", "元に戻す日時は切替から1年以内で指定してください。");
  }
  const previous = managedLink(existing, authorization, runtime.shortOrigin).schedule;
  await runtime.db.batch([
    runtime.db.prepare(
      `INSERT INTO link_schedules (id, link_id, circle_id, destination_url, switch_at, revert_at, switched_at, revert_url, created_by_user_id, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, NULL, ?7, ?8)
       ON CONFLICT (link_id) DO UPDATE SET id = excluded.id, destination_url = excluded.destination_url, switch_at = excluded.switch_at,
         revert_at = excluded.revert_at, switched_at = NULL, revert_url = NULL, created_by_user_id = excluded.created_by_user_id,
         created_at = excluded.created_at`,
    ).bind(crypto.randomUUID(), existing.id, existing.circle_id, destinationUrl, input.switchAt, input.revertAt, authorization.account.id, current),
    auditLink(runtime.db, authorization.account.id, existing, "schedule_set", { after: destinationUrl }, {
      ...(previous ? { before: scheduleValue(previous) } : {}),
      after: scheduleValue(input),
    }),
  ]);
  const schedule = { destinationUrl, switchAt: input.switchAt, revertAt: input.revertAt, switched: 0, revertUrl: null };
  return managedLink({ ...existing, schedule: JSON.stringify(schedule) }, authorization, runtime.shortOrigin);
}

export async function cancelLinkSchedule(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: { linkId: string },
): Promise<ManagedLink> {
  const existing = await existingLink(runtime.db, input.linkId);
  const circle = circleWithPermission(authorization, existing.circle_id, "link.update");
  assertWorkScopeForExisting(circle, existing);
  await runtime.limitOperation(operationKey(authorization, existing.circle_id));
  const schedule = managedLink(existing, authorization, runtime.shortOrigin).schedule;
  if (!schedule) throw new Li1ApiError(404, "SCHEDULE_NOT_FOUND", "このリンクに予約はありません。");
  const [deleted] = await runtime.db.batch([
    runtime.db.prepare("DELETE FROM link_schedules WHERE link_id = ?").bind(existing.id),
    auditLink(runtime.db, authorization.account.id, existing, "schedule_cancel", { after: schedule.destinationUrl }, { before: scheduleValue(schedule) }),
  ]);
  if (!deleted || deleted.meta.changes < 1) throw new Li1ApiError(404, "SCHEDULE_NOT_FOUND", "このリンクに予約はありません。");
  return managedLink({ ...existing, schedule: null }, authorization, runtime.shortOrigin);
}

type DueSchedule = {
  id: string;
  link_id: string;
  circle_id: string;
  destination_url: string;
  switch_at: number;
  revert_at: number | null;
  switched_at: number | null;
  revert_url: string | null;
  created_by_user_id: string;
  code: string | null;
  current_url: string | null;
  link_updated_at: number | null;
  stopped: number;
  circle_suspended: number;
};

const SCHEDULES_PER_RUN = 50;

export type ScheduleOutcome = "switched" | "reverted" | "skipped" | "dropped" | "retry";

export async function applyDueLinkSchedules(db: D1Database): Promise<Record<ScheduleOutcome, number>> {
  const current = now();
  const due = await retryIdempotentD1Operation("read due link schedules", () => db.prepare(
    `SELECT s.id, s.link_id, s.circle_id, s.destination_url, s.switch_at, s.revert_at, s.switched_at, s.revert_url, s.created_by_user_id,
       l.code, l.destination_url AS current_url, l.updated_at AS link_updated_at,
       EXISTS (SELECT 1 FROM link_suspensions x WHERE x.code = l.code) AS stopped,
       EXISTS (SELECT 1 FROM suspended_circles c WHERE c.circle_id = s.circle_id) AS circle_suspended
     FROM link_schedules s LEFT JOIN links l ON l.id = s.link_id
     WHERE (s.switched_at IS NULL AND s.switch_at <= ?1) OR (s.switched_at IS NOT NULL AND s.revert_at <= ?1)
     ORDER BY CASE WHEN s.switched_at IS NULL THEN s.switch_at ELSE s.revert_at END LIMIT ?2`,
  ).bind(current, SCHEDULES_PER_RUN).all<DueSchedule>());
  const counts: Record<ScheduleOutcome, number> = { switched: 0, reverted: 0, skipped: 0, dropped: 0, retry: 0 };
  for (const schedule of due.results) counts[await applySchedule(db, schedule, current)] += 1;
  return counts;
}

async function applySchedule(db: D1Database, schedule: DueSchedule, current: number): Promise<ScheduleOutcome> {
  if (schedule.code === null || schedule.current_url === null || schedule.link_updated_at === null) {
    await db.prepare("DELETE FROM link_schedules WHERE id = ?").bind(schedule.id).run();
    return "dropped";
  }
  const linkSnapshot = "EXISTS (SELECT 1 FROM links WHERE id = ?2 AND destination_url = ?3 AND updated_at = ?4)";
  const skipReason = schedule.stopped ? "link_stopped"
    : schedule.circle_suspended ? "circle_suspended"
      : schedule.switched_at === null && schedule.revert_at !== null && schedule.revert_at <= current ? "expired"
        : schedule.switched_at !== null && schedule.current_url !== schedule.destination_url ? "changed"
          : null;
  if (skipReason) {
    const reasonStillApplies = skipReason === "link_stopped"
      ? "EXISTS (SELECT 1 FROM link_suspensions WHERE code = (SELECT code FROM links WHERE id = ?2))"
      : skipReason === "circle_suspended"
        ? "EXISTS (SELECT 1 FROM suspended_circles WHERE circle_id = s.circle_id)"
        : skipReason === "expired" ? "s.switched_at IS NULL AND s.revert_at <= ?5"
          : "s.switched_at IS NOT NULL AND s.destination_url <> ?3";
    const canSkip = `${linkSnapshot} AND EXISTS (SELECT 1 FROM link_schedules s WHERE s.id = ?1
      AND ((s.switched_at IS NULL AND s.switch_at <= ?5) OR (s.switched_at IS NOT NULL AND s.revert_at <= ?5))
      AND ${reasonStillApplies})`;
    const [, dropped] = await db.batch([
      conditionalAudit(db, canSkip, schedule, "schedule_skip", null, schedule.destination_url, current, skipReason),
      db.prepare(`DELETE FROM link_schedules WHERE id = ?1 AND ${canSkip}`)
        .bind(schedule.id, schedule.link_id, schedule.current_url, schedule.link_updated_at, current),
    ]);
    return dropped && dropped.meta.changes > 0 ? "skipped" : "retry";
  }
  const reverting = schedule.switched_at !== null;
  const destination = reverting ? schedule.revert_url! : schedule.destination_url;
  const claimedSchedule = { ...schedule, id: crypto.randomUUID() };
  const claimed = "EXISTS (SELECT 1 FROM link_schedules WHERE id = ?1)";
  const linkAsRead = `EXISTS (SELECT 1 FROM links l WHERE l.id = ?2 AND l.destination_url = ?3 AND l.updated_at = ?4
    AND NOT EXISTS (SELECT 1 FROM link_suspensions WHERE code = l.code)
    AND NOT EXISTS (SELECT 1 FROM suspended_circles WHERE circle_id = l.circle_id))`;
  const [claim] = await db.batch([
    db.prepare(`UPDATE link_schedules SET id = ?6, switched_at = COALESCE(switched_at, ?5),
      revert_url = CASE WHEN switched_at IS NULL THEN CASE WHEN revert_at IS NULL THEN NULL ELSE ?3 END ELSE revert_url END
      WHERE id = ?1 AND switched_at IS ${reverting ? "NOT NULL" : "NULL"} AND ${linkAsRead}`)
      .bind(schedule.id, schedule.link_id, schedule.current_url, schedule.link_updated_at, current, claimedSchedule.id),
    conditionalAudit(db, claimed, claimedSchedule, reverting ? "schedule_revert" : "schedule_switch", schedule.current_url, destination, current),
    db.prepare(`UPDATE links SET destination_url = ?6, updated_at = ?5 WHERE id = ?2 AND ${claimed}`)
      .bind(claimedSchedule.id, schedule.link_id, null, null, current, destination),
    db.prepare(`INSERT INTO cache_purges (tag, requested_at) SELECT ?2, ?3 WHERE ${claimed}
      ON CONFLICT (tag) DO UPDATE SET requested_at = excluded.requested_at`)
      .bind(claimedSchedule.id, linkCacheTag(schedule.code), current),
    db.prepare(`DELETE FROM link_schedules WHERE id = ?1${reverting ? "" : " AND revert_at IS NULL"}`)
      .bind(claimedSchedule.id),
  ]);
  return claim && claim.meta.changes > 0 ? reverting ? "reverted" : "switched" : "retry";
}

function conditionalAudit(
  db: D1Database,
  condition: string,
  schedule: DueSchedule,
  action: "schedule_switch" | "schedule_revert" | "schedule_skip",
  before: string | null,
  after: string,
  current: number,
  valueAfter: string | null = null,
): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO link_audit (id, link_id, circle_id, actor_user_id, action, destination_before, destination_after, destination_after_exact,
       value_before, value_after, created_at)
     SELECT ?6, ?2, ?7, ?8, ?9, ?10, ?11, ?12, NULL, ?13, ?5 WHERE ${condition}`,
  ).bind(
    schedule.id, schedule.link_id, schedule.current_url, schedule.link_updated_at, current,
    crypto.randomUUID(), schedule.circle_id, schedule.created_by_user_id, action,
    before === null ? null : auditableUrl(before), auditableUrl(after), auditableUrl(after) === after ? 1 : 0, valueAfter,
  );
}

type AuditRow = {
  id: string;
  action: string;
  actor_user_id: string;
  destination_before: string | null;
  destination_after: string | null;
  destination_after_exact: number | null;
  value_before: string | null;
  value_after: string | null;
  created_at: number;
};

export type LinkHistoryEntry = {
  id: string;
  action: string;
  createdAt: number;
  actor: { id: string; you: boolean };
  destinationBefore: string | null;
  destinationAfter: string | null;
  restorable: boolean;
  before: string | null;
  after: string | null;
  schedule: { switchAt: number; revertAt: number | null } | null;
};

const HISTORY_LIMIT = 50;
const DESTINATION_SETTING = new Set(["create", "update_destination", "schedule_switch", "schedule_revert"]);

export async function listLinkHistory(
  runtime: Li1Runtime,
  authorization: Li1AuthorizationContext,
  input: { linkId: string },
): Promise<{ entries: LinkHistoryEntry[]; hasMore: boolean }> {
  const existing: LinkRow = await existingLink(runtime.db, input.linkId);
  const circle = circleWithPermission(authorization, existing.circle_id, "link.view");
  assertWorkScopeForExisting(circle, existing);
  await runtime.limitRead(`actor:${authorization.account.id}`);
  const rows = await runtime.db.prepare(
    `SELECT id, action, actor_user_id, destination_before, destination_after, destination_after_exact, value_before, value_after, created_at
     FROM link_audit WHERE link_id = ? AND circle_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).bind(existing.id, existing.circle_id, HISTORY_LIMIT + 1).all<AuditRow>();
  return {
    entries: rows.results.slice(0, HISTORY_LIMIT).map((row) => {
      const scheduleJson = row.action === "schedule_set" ? row.value_after : row.action === "schedule_cancel" ? row.value_before : null;
      const isSchedule = row.action === "schedule_set" || row.action === "schedule_cancel";
      return {
        id: row.id,
        action: row.action,
        createdAt: row.created_at,
        actor: { id: row.actor_user_id, you: row.actor_user_id === authorization.account.id },
        destinationBefore: row.destination_before,
        destinationAfter: row.destination_after,
        restorable: DESTINATION_SETTING.has(row.action) && row.destination_after_exact === 1,
        before: isSchedule ? null : row.value_before,
        after: isSchedule ? null : row.value_after,
        schedule: scheduleJson === null ? null : JSON.parse(scheduleJson) as { switchAt: number; revertAt: number | null },
      };
    }),
    hasMore: rows.results.length > HISTORY_LIMIT,
  };
}
