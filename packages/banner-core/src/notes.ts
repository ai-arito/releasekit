import { NOTE_BODY_MAX_LENGTH } from "./banner-limits";
import { circleAndWork, circleScopeForPermission } from "./banners";
import { now } from "./crypto";
import { BannerApiError } from "./http";
import type { BannerAuthorizationContext, BannerRuntime } from "./runtime";

export { NOTE_BODY_MAX_LENGTH };

export type Note = { body: string; updatedAt: number };

export type NoteLocation =
  | { scope: "circle"; circleId: string }
  | { scope: "work"; workId: string; circleId?: string };

export type NoteWriteInput = {
  body: string;
  expectedUpdatedAt: number | null;
};

type NoteRow = { body: string; updated_at: number };
type NoteTarget = { circleId: string; workId: string | null };

function noteTarget(
  authorization: BannerAuthorizationContext,
  location: NoteLocation,
  permission: "banner.view" | "banner.update",
): NoteTarget {
  if (location.scope === "work") {
    const { circle, work } = circleAndWork(authorization, location.workId, permission);
    if (location.circleId !== undefined && location.circleId !== circle.id) {
      throw new BannerApiError(404, "WORK_NOT_FOUND", "作品が見つかりません。");
    }
    return { circleId: circle.id, workId: work.id };
  }
  const circle = circleScopeForPermission(authorization, location.circleId, permission);
  return { circleId: circle.id, workId: null };
}

function storageKey(target: NoteTarget): { scope: "circle" | "work"; targetId: string } {
  return target.workId === null
    ? { scope: "circle", targetId: target.circleId }
    : { scope: "work", targetId: target.workId };
}

export function normalizeNoteBody(value: string): string {
  const body = value.trim();
  if ([...body].length > NOTE_BODY_MAX_LENGTH) {
    throw new BannerApiError(422, "NOTE_TOO_LONG", `メモは${NOTE_BODY_MAX_LENGTH}文字以内で入力してください。`);
  }
  return body;
}

export async function getNote(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  location: NoteLocation,
): Promise<Note | null> {
  const target = noteTarget(authorization, location, "banner.view");
  const key = storageKey(target);
  const row = await runtime.db.prepare(
    "SELECT body, updated_at FROM notes WHERE circle_id = ? AND scope = ? AND target_id = ?",
  ).bind(target.circleId, key.scope, key.targetId).first<NoteRow>();
  return row ? { body: row.body, updatedAt: row.updated_at } : null;
}

export async function saveNote(
  runtime: BannerRuntime,
  authorization: BannerAuthorizationContext,
  location: NoteLocation,
  input: NoteWriteInput,
): Promise<Note | null> {
  const target = noteTarget(authorization, location, "banner.update");
  await runtime.limitOperation(`circle:${target.circleId}`);
  const key = storageKey(target);
  const body = normalizeNoteBody(input.body);
  const updatedAt = Math.max(now(), (input.expectedUpdatedAt ?? 0) + 1);
  let result: D1Result;
  if (body === "") {
    if (input.expectedUpdatedAt === null) {
      const existing = await runtime.db.prepare(
        "SELECT 1 FROM notes WHERE circle_id = ? AND scope = ? AND target_id = ?",
      ).bind(target.circleId, key.scope, key.targetId).first<number>();
      if (existing !== null) {
        throw new BannerApiError(409, "NOTE_CONFLICT", "メモが別の操作で変更されています。最新のメモを読み込んでください。");
      }
      return null;
    }
    result = await runtime.db.prepare(
      "DELETE FROM notes WHERE circle_id = ? AND scope = ? AND target_id = ? AND updated_at = ?",
    ).bind(target.circleId, key.scope, key.targetId, input.expectedUpdatedAt).run();
  } else if (input.expectedUpdatedAt === null) {
    result = await runtime.db.prepare(
      `INSERT OR IGNORE INTO notes
        (circle_id, scope, target_id, body, created_by_user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      target.circleId,
      key.scope,
      key.targetId,
      body,
      authorization.account.id,
      updatedAt,
      updatedAt,
    ).run();
  } else {
    result = await runtime.db.prepare(
      "UPDATE notes SET body = ?, updated_at = ? WHERE circle_id = ? AND scope = ? AND target_id = ? AND updated_at = ?",
    ).bind(body, updatedAt, target.circleId, key.scope, key.targetId, input.expectedUpdatedAt).run();
  }
  if (result.meta.changes !== 1) {
    throw new BannerApiError(409, "NOTE_CONFLICT", "メモが別の操作で変更されています。最新のメモを読み込んでください。");
  }
  return body === "" ? null : { body, updatedAt };
}
