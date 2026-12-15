import type { Bindings } from "../types";
import { versionedMediaUrl } from "../../shared/media";
import { now } from "./crypto";
import { audit } from "./db";
import { ApiError } from "./http";
import { replaceMediaObject, type DeferOperation, type MediaUpload } from "./media";

type AccountOperationActor = { userId: string; auditMetadata: Record<string, unknown> };

export async function updateAccountProfile(
  env: Bindings,
  actor: AccountOperationActor,
  input: { displayName?: string; theme?: "system" | "light" | "dark"; developerMode?: boolean },
  afterUpdate?: () => void,
) {
  await env.DB.prepare(
    `UPDATE users
     SET display_name = COALESCE(?, display_name),
         theme = COALESCE(?, theme),
         developer_mode = COALESCE(?, developer_mode),
         updated_at = ?
     WHERE id = ? AND status = 'active'`,
  ).bind(
    input.displayName ?? null,
    input.theme ?? null,
    input.developerMode === undefined ? null : input.developerMode ? 1 : 0,
    now(),
    actor.userId,
  ).run();
  afterUpdate?.();
  await audit(env.DB, {
    actorUserId: actor.userId,
    action: "account.profile.updated",
    targetType: "user",
    targetId: actor.userId,
    metadata: {
      ...actor.auditMetadata,
      ...(input.developerMode !== undefined ? { developerMode: input.developerMode } : {}),
    },
  });
  return {
    updated: true,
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
