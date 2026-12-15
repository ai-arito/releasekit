-- メールアドレスの変更: 変更前のアドレスを残し、確定を変更前のアドレスへ知らせる。
-- 確定から7日間は、変更前のアドレスに届いたリンクで元に戻せる（revert_*）。
-- この移行より前に確定した変更は、変更前のアドレスが分からないため元に戻す対象にしない（revert_expires_at は NULL のまま）。
ALTER TABLE email_change_requests ADD COLUMN old_email TEXT COLLATE NOCASE;
ALTER TABLE email_change_requests ADD COLUMN revert_token_hash TEXT;
ALTER TABLE email_change_requests ADD COLUMN revert_expires_at INTEGER;
ALTER TABLE email_change_requests ADD COLUMN reverted_at INTEGER;

CREATE UNIQUE INDEX email_change_requests_revert_token_unique
ON email_change_requests(revert_token_hash)
WHERE revert_token_hash IS NOT NULL;

-- 確認待ちの申請の変更前のアドレスは、まだ変わっていない今のアドレス。
UPDATE email_change_requests
SET old_email = (SELECT email FROM users WHERE users.id = email_change_requests.user_id)
WHERE consumed_at IS NULL AND cancelled_at IS NULL;

-- ログインに使った方法。パスキー以外でログインした端末には、パスキーがないことがある。
-- この移行より前のログインは記録がないため NULL のまま。
ALTER TABLE sessions ADD COLUMN authentication_method TEXT
  CHECK (authentication_method IN ('passkey', 'google', 'discord', 'github', 'email'));

-- パスキーを作った端末のブラウザ（User-Agent）。一覧で「どの端末で作ったか」を見分けるために使う。
ALTER TABLE passkeys ADD COLUMN created_user_agent TEXT;

-- パスキー以外でログインした直後の端末で、登録済みのパスキーの代わりにメールの確認コードで本人確認する。
-- パスキーの追加だけに使え、ログインしたセッションに結び付く。コードはハッシュだけを保存する。
CREATE TABLE sensitive_action_email_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('passkey_add')),
  code_hash TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX sensitive_action_email_codes_session_idx
ON sensitive_action_email_codes(session_id, action);

CREATE INDEX sensitive_action_email_codes_expiry_idx
ON sensitive_action_email_codes(expires_at);
