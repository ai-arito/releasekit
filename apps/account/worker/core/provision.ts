import { now } from "./crypto";
import { newCircleStatements } from "./circle-creation";
import { workLanguageHash } from "./work-language-sync";

export type NewUserInput = {
  id: string;
  email: string;
  displayName: string;
  webauthnUserId: string;
  avatarKey?: string | null;
  withPersonalCircle: boolean;
};

export type ProvisionUserResult = {
  statements: D1PreparedStatement[];
  createdWork: { circleId: string; workId: string } | null;
};

export async function provisionUserStatements(db: D1Database, input: NewUserInput): Promise<ProvisionUserResult> {
  const current = now();
  const userStatement = db.prepare(
    `INSERT INTO users
      (id, email, email_verified_at, display_name, avatar_key, theme, status, webauthn_user_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'system', 'active', ?, ?, ?)`,
  ).bind(input.id, input.email, current, input.displayName, input.avatarKey ?? null, input.webauthnUserId, current, current);
  if (!input.withPersonalCircle) return { statements: [userStatement], createdWork: null };
  const circleId = crypto.randomUUID();
  const workId = crypto.randomUUID();
  const groupId = crypto.randomUUID();
  const operationId = crypto.randomUUID();
  const primaryLocale = "ja";
  const locales = ["ja"];
  const localesJson = JSON.stringify(locales);
  const payloadHash = await workLanguageHash({ circleId, workId, primaryLocale, locales });
  return {
    createdWork: { circleId, workId },
    statements: [
      userStatement,
      ...newCircleStatements(db, { circleId, groupId, ownerId: input.id, name: `${input.displayName}のサークル`, current }),
      db.prepare(
        `INSERT INTO works
          (id, circle_id, name, status, created_at, updated_at)
         VALUES (?, ?, '最初の作品', 'active', ?, ?)`,
      ).bind(workId, circleId, current, current),
      db.prepare(
        `INSERT INTO work_language_sync
          (work_id, circle_id, revision, operation_id, primary_locale, locales_json, payload_hash, write_active,
           banner_ack_revision, logset_ack_revision, banner_error_code, logset_error_code, last_attempt_at, attempt_count, committed_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, 1, 0, 0, 'PENDING', 'PENDING', 0, 0, ?)`,
      ).bind(workId, circleId, operationId, primaryLocale, localesJson, payloadHash, current),
      db.prepare(
        `UPDATE works
         SET primary_locale = ?, enabled_locales_json = ?, updated_at = ?
         WHERE id = ? AND circle_id = ? AND status = 'active'`,
      ).bind(primaryLocale, localesJson, current, workId, circleId),
      db.prepare(
        `UPDATE work_language_sync
         SET write_active = 0
         WHERE work_id = ? AND circle_id = ? AND write_active = 1`,
      ).bind(workId, circleId),
    ],
  };
}
