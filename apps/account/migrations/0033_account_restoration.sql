-- 削除申請中のアカウントでログインしたときに発行する、削除の取り消し用の一時チケット。
-- ログインで本人確認が済んだことを表し、トークンはハッシュだけを保存する。
CREATE TABLE account_restoration_tickets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  authentication_method TEXT NOT NULL
    CHECK (authentication_method IN ('passkey', 'google', 'discord', 'github', 'email')),
  return_to TEXT,
  invitation_id TEXT REFERENCES invitations(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX account_restoration_tickets_expiry_idx
ON account_restoration_tickets(expires_at);
