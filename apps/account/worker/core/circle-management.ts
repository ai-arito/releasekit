import type { Bindings } from "../types";
import { versionedMediaUrl } from "../../shared/media";
import type { CircleOperationContext } from "./circle-operations";
import { now } from "./crypto";
import { audit, auditStatements } from "./db";
import { ApiError } from "./http";
import { ACCOUNT_DELETION_RETENTION_DAYS } from "./deletion";
import { replaceMediaObject, type DeferOperation, type MediaUpload } from "./media";
import { circleDeletionNotificationStatements, deliverServiceDeletionNotifications } from "./service-deletion-notifications";

export async function updateCircle(env: Bindings, { circleId, actor }: CircleOperationContext, input: { name?: string; allowedEmailDomains?: readonly string[] }) {
  const statements: D1PreparedStatement[] = [env.DB.prepare(
    `UPDATE circles SET name = COALESCE(?, name), updated_at = ? WHERE id = ? AND status = 'active'`,
  ).bind(input.name ?? null, now(), circleId)];
  if (input.allowedEmailDomains) {
    statements.push(env.DB.prepare("DELETE FROM circle_email_domains WHERE circle_id = ?").bind(circleId));
    for (const domain of new Set(input.allowedEmailDomains)) {
      statements.push(env.DB.prepare("INSERT INTO circle_email_domains (circle_id, domain) VALUES (?, ?)").bind(circleId, domain));
    }
  }
  statements.push(...auditStatements(env.DB, [{ actorUserId: actor.userId, circleId, action: "circle.updated", targetType: "circle", targetId: circleId, metadata: actor.auditMetadata }]));
  await env.DB.batch(statements);
  return { updated: true };
}

export async function setCircleIcon(env: Bindings, { circleId }: CircleOperationContext, readImage: () => MediaUpload, defer?: DeferOperation) {
  const current = await env.DB.prepare("SELECT icon_key FROM circles WHERE id = ? AND status = 'active'")
    .bind(circleId).first<{ icon_key: string | null }>();
  if (!current) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  const image = readImage();
  const key = `circles/${circleId}/${crypto.randomUUID()}`;
  const updatedAt = now();
  await replaceMediaObject(env, { ...image, key, previousKey: current.icon_key, customMetadata: { circleId, kind: "circle-icon" } },
    () => env.DB.prepare("UPDATE circles SET icon_key = ?, updated_at = ? WHERE id = ?").bind(key, updatedAt, circleId).run(), defer);
  return { iconUrl: versionedMediaUrl(`/api/v1/circles/${circleId}/icon`, updatedAt) };
}

export async function requestCircleDeletion(env: Bindings, { circleId, actor }: CircleOperationContext, defer?: DeferOperation) {
  const circle = await env.DB.prepare("SELECT name FROM circles WHERE id = ? AND status = 'active'")
    .bind(circleId).first<{ name: string }>();
  if (!circle) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  const current = now();
  const [deletion] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE circles SET status = 'deletion_requested', deletion_requested_at = ?, updated_at = ?
       WHERE id = ? AND status = 'active'`,
    ).bind(current, current, circleId),
    ...circleDeletionNotificationStatements(env.DB, { circleId, occurredAt: current }),
  ]);
  if (deletion?.meta.changes !== 1) throw new ApiError(404, "CIRCLE_NOT_FOUND", "サークルが見つかりません。");
  const delivery = deliverServiceDeletionNotifications(env, { subjectIds: [circleId] });
  if (defer) defer(delivery);
  else await delivery;
  await audit(env.DB, { actorUserId: actor.userId, circleId, action: "circle.deletion_requested", targetType: "circle", targetId: circleId, metadata: actor.auditMetadata });
  return { deletionRequested: true, deletesAt: current + ACCOUNT_DELETION_RETENTION_DAYS * 24 * 60 * 60_000 };
}
