export async function consumePasskeyChallenge(
  db: D1Database,
  input: { idHash: string; flow: "passkey_login" | "passkey_add"; userId: string | null; sessionId: string | null },
): Promise<{ challenge: string; reauthenticationMethod: "passkey" | "email_code" | null } | null> {
  const row = await db.prepare(
    `DELETE FROM auth_challenges WHERE id_hash = ? AND flow = ?
     AND user_id IS ? AND session_id IS ? AND expires_at > ? RETURNING challenge, reauthentication_method`,
  ).bind(input.idHash, input.flow, input.userId, input.sessionId, Date.now())
    .first<{ challenge: string; reauthentication_method: "passkey" | "email_code" | null }>();
  return row ? { challenge: row.challenge, reauthenticationMethod: row.reauthentication_method } : null;
}

export async function consumeReauthenticationChallenge(
  db: D1Database,
  input: { idHash: string; userId: string; sessionId: string; action: string },
): Promise<{ challenge: string } | null> {
  return db.prepare(
    `DELETE FROM sensitive_action_challenges WHERE id_hash = ? AND user_id = ?
     AND session_id = ? AND action = ? AND expires_at > ? RETURNING challenge`,
  ).bind(input.idHash, input.userId, input.sessionId, input.action, Date.now()).first<{ challenge: string }>();
}
