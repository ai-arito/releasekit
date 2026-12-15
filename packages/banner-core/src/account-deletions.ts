import { z } from "zod";
import {
  circleBannerCacheTag,
  circleMediaCacheTag,
  queuePurge,
  workBannerCacheTag,
  workMediaCacheTag,
} from "./banner-cache";
import { boundedOperation } from "./bounded-operation";
import { BannerApiError } from "./http";
import type { BannerRuntime } from "./runtime";

export const bannerAccountDeletionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("circle.deleted"),
    circleId: z.uuid(),
    workId: z.null(),
    occurredAt: z.int().positive(),
  }).strict(),
  z.object({
    type: z.literal("work.deleted"),
    circleId: z.uuid(),
    workId: z.uuid(),
    occurredAt: z.int().positive(),
  }).strict(),
]);

export type BannerAccountDeletion = z.infer<typeof bannerAccountDeletionSchema>;

const R2_DELETE_BATCH = 1000;
const D1_BIND_BATCH = 50;

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

export async function deleteBannerAccountTarget(
  runtime: BannerRuntime,
  input: BannerAccountDeletion,
): Promise<void> {
  await boundedOperation(applyAccountDeletion(runtime, input), 15_000, () => new BannerApiError(
    503,
    "ACCOUNT_DELETION_PENDING",
    "削除後の処理が完了していません。同じ通知を再送してください。",
    { type: input.type, circleId: input.circleId, workId: input.workId },
  ));
}

async function applyAccountDeletion(runtime: BannerRuntime, input: BannerAccountDeletion): Promise<void> {
  const target = input.type === "circle.deleted"
    ? {
      column: "circle_id",
      id: input.circleId,
      tags: [circleBannerCacheTag(input.circleId), circleMediaCacheTag(input.circleId)],
    }
    : {
      column: "work_id",
      id: input.workId,
      tags: [workBannerCacheTag(input.workId), workMediaCacheTag(input.workId), circleMediaCacheTag(input.circleId)],
    };

  runtime.invalidatePublicWorkCache?.(
    input.type === "circle.deleted"
      ? { circleId: input.circleId }
      : { workId: input.workId },
  );

  await runtime.db.batch([
    runtime.db.prepare(
      `INSERT INTO media_deletions (media_key, circle_id, work_id, byte_size)
       SELECT DISTINCT variant.media_key, banner.circle_id, banner.work_id, variant.byte_size
       FROM banner_variants variant
       JOIN banners banner ON banner.id = variant.banner_id
       WHERE banner.${target.column} = ?
       ON CONFLICT(media_key) DO UPDATE SET
         circle_id = excluded.circle_id,
         work_id = excluded.work_id,
         byte_size = MAX(media_deletions.byte_size, excluded.byte_size)`,
    ).bind(target.id),
    runtime.db.prepare(`DELETE FROM banners WHERE ${target.column} = ?`).bind(target.id),
    runtime.db.prepare(`DELETE FROM work_media_guidance WHERE ${target.column} = ?`).bind(target.id),
    runtime.db.prepare(`DELETE FROM work_language_settings WHERE ${target.column} = ?`).bind(target.id),
    input.type === "circle.deleted"
      ? runtime.db.prepare("DELETE FROM work_language_receipts WHERE circle_id = ?").bind(input.circleId)
      : runtime.db.prepare("DELETE FROM work_language_receipts WHERE circle_id = ? AND work_id = ?").bind(input.circleId, input.workId),
    runtime.db.prepare(`DELETE FROM public_json_li1_links WHERE ${target.column} = ?`).bind(target.id),
    input.type === "circle.deleted"
      ? runtime.db.prepare("DELETE FROM notes WHERE circle_id = ?").bind(input.circleId)
      : runtime.db.prepare("DELETE FROM notes WHERE circle_id = ? AND scope = 'work' AND target_id = ?")
        .bind(input.circleId, input.workId),
    queuePurge(runtime.db, target.tags),
  ]);

  const pending = await runtime.db.prepare(`SELECT media_key FROM media_deletions WHERE ${target.column} = ?`)
    .bind(target.id).all<{ media_key: string }>();
  const keys = pending.results.map((row) => row.media_key);
  for (const batch of chunks(keys, R2_DELETE_BATCH)) await runtime.media.delete(batch);
  if (keys.length > 0) {
    for (const batch of chunks(keys, D1_BIND_BATCH)) {
      const placeholders = batch.map(() => "?").join(", ");
      await runtime.db.batch([
        runtime.db.prepare(
          `UPDATE r2_media_usage
           SET total_bytes = MAX(0, total_bytes - COALESCE((
             SELECT SUM(byte_size) FROM media_deletions WHERE media_key IN (${placeholders})
           ), 0))
           WHERE id = 1`,
        ).bind(...batch),
        runtime.db.prepare(
          `DELETE FROM media_deletions WHERE media_key IN (${placeholders})`,
        ).bind(...batch),
      ]);
    }
  }

  runtime.flushPublicCachePurges();
  console.log(JSON.stringify({
    message: "account deletion processed",
    type: input.type,
    circleId: input.circleId,
    workId: input.workId,
    mediaDeleted: keys.length,
  }));
}
