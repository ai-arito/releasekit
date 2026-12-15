CREATE TABLE sensitive_action_challenges_next (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN (
    'email_change', 'account_delete', 'passkey_add', 'passkey_delete',
    'identity_link', 'identity_unlink', 'mcp_authorize'
  )),
  challenge TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

INSERT INTO sensitive_action_challenges_next
SELECT * FROM sensitive_action_challenges;

DROP TABLE sensitive_action_challenges;
ALTER TABLE sensitive_action_challenges_next RENAME TO sensitive_action_challenges;
CREATE INDEX sensitive_action_challenges_expiry_idx
ON sensitive_action_challenges(expires_at);

CREATE TABLE sensitive_action_authorizations_next (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN (
    'email_change', 'account_delete', 'passkey_add', 'passkey_delete',
    'identity_link', 'identity_unlink', 'mcp_authorize'
  )),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

INSERT INTO sensitive_action_authorizations_next
SELECT * FROM sensitive_action_authorizations;

DROP TABLE sensitive_action_authorizations;
ALTER TABLE sensitive_action_authorizations_next RENAME TO sensitive_action_authorizations;
CREATE INDEX sensitive_action_authorizations_expiry_idx
ON sensitive_action_authorizations(expires_at, consumed_at);
