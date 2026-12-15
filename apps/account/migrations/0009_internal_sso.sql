CREATE TABLE internal_sso_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uri TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Sanitized for OSS

CREATE TABLE internal_sso_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES internal_sso_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX internal_sso_codes_expiry_idx
ON internal_sso_codes(expires_at, consumed_at);
