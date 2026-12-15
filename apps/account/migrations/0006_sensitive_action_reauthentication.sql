CREATE TABLE sensitive_action_challenges (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('email_change', 'account_delete')),
  challenge TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX sensitive_action_challenges_expiry_idx
ON sensitive_action_challenges(expires_at);

CREATE TABLE sensitive_action_authorizations (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('email_change', 'account_delete')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX sensitive_action_authorizations_expiry_idx
ON sensitive_action_authorizations(expires_at, consumed_at);

ALTER TABLE email_change_requests ADD COLUMN cancel_token_hash TEXT;
ALTER TABLE email_change_requests ADD COLUMN cancelled_at INTEGER;

CREATE UNIQUE INDEX email_change_requests_cancel_token_unique
ON email_change_requests(cancel_token_hash)
WHERE cancel_token_hash IS NOT NULL;
