import type { DefaultHomeService } from "../../shared/account-types";
import type { Bindings } from "../types";
import { versionedMediaUrl } from "../../shared/media";
import { now } from "./crypto";
import { auditStatements, type AuditInput } from "./db";
import { setLoginNoticeStatement } from "./notification-settings";
import { ApiError } from "./http";
import { replaceMediaObject, type DeferOperation, type MediaUpload } from "./media";

type AccountOperationActor = { userId: string; auditMetadata: Record<string, unknown> };

export async function updateAccountProfile(
  env: Bindings,
  actor: AccountOperationActor,
  input: { displayName?: string; theme?: "system" | "light" | "dark"; developerMode?: boolean; defaultHomeService?: DefaultHomeService },
  loginNotice?: boolean,
) {
  const update = env.DB.prepare(
    `UPDATE users
     SET display_name = COALESCE(?, display_name),
         theme = COALESCE(?, theme),
         developer_mode = COALESCE(?, developer_mode),
         default_home_service = COALESCE(?, default_home_service),
         updated_at = ?
     WHERE id = ? AND status = 'active'`,
  ).bind(
    input.displayName ?? null,
    input.theme ?? null,
    input.developerMode === undefined ? null : input.developerMode ? 1 : 0,
    input.defaultHomeService ?? null,
    now(),
    actor.userId,
  );
  const statements = [update];
  const events: AuditInput[] = [];
  if (loginNotice !== undefined) {
    statements.push(setLoginNoticeStatement(env.DB, actor.userId, loginNotice));
    events.push({
      actorUserId: actor.userId,
      action: "account.notification_settings.updated",
      targetType: "user",
      targetId: actor.userId,
      metadata: { loginNotice },
    });
  }
  events.push({
    actorUserId: actor.userId,
    action: "account.profile.updated",
    targetType: "user",
    targetId: actor.userId,
    metadata: {
      ...actor.auditMetadata,
      ...(input.defaultHomeService !== undefined ? { defaultHomeService: input.defaultHomeService } : {}),
      ...(input.developerMode !== undefined ? { developerMode: input.developerMode } : {}),
    },
  });
  await env.DB.batch([...statements, ...auditStatements(env.DB, events)]);
  return {
    updated: true,
    ...(input.defaultHomeService !== undefined ? { defaultHomeService: input.defaultHomeService } : {}),
    ...(input.developerMode !== undefined ? { developerMode: input.developerMode } : {}),
  };
}

export async function renamePasskey(env: Bindings, userId: string, input: { credentialId: string; name: string }) {
  const result = await env.DB.prepare("UPDATE passkeys SET name = ? WHERE credential_id = ? AND user_id = ?")
    .bind(input.name, input.credentialId, userId).run();
  if (result.meta.changes === 0) throw new ApiError(404, "PASSKEY_NOT_FOUND", "パスキーが見つかりません。");
  return { updated: true };
}

export async function setAccountAvatar(env: Bindings, actor: AccountOperationActor, image: MediaUpload, previousKey: string | null, defer?: DeferOperation) {
  const key = `users/${actor.userId}/${crypto.randomUUID()}`;
  const updatedAt = now();
  await replaceMediaObject(env, { ...image, key, previousKey, customMetadata: { ownerId: actor.userId, kind: "user-avatar" } },
    () => env.DB.prepare("UPDATE users SET avatar_key = ?, updated_at = ? WHERE id = ?")
      .bind(key, updatedAt, actor.userId).run(), defer);
  return { avatarUrl: versionedMediaUrl("/api/v1/account/me/avatar", updatedAt) };
}
