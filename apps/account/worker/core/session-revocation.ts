import { now } from './crypto';
import { ApiError } from './http';

export async function revokeOwnedSession(db: D1Database, userId: string, sessionId: string) {
  await revokeOwnedSessionWithChange(db, userId, sessionId);
  return { revoked: true as const };
}

export async function revokeOwnedSessionWithChange(db: D1Database, userId: string, sessionId: string) {
  const result = await db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .bind(now(), sessionId, userId).run();
  const changed = result.meta.changes > 0;
  if (!changed) {
    const owned = await db.prepare('SELECT id FROM sessions WHERE id = ? AND user_id = ?').bind(sessionId, userId).first();
    if (!owned) throw new ApiError(404, 'SESSION_NOT_FOUND', 'ログイン状態が見つかりません。');
  }
  return { revoked: true as const, changed };
}
