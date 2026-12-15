CREATE TABLE circle_integration_refresh_families (
  id TEXT PRIMARY KEY,
  integration_id TEXT NOT NULL REFERENCES circle_integrations(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES circle_integration_user_grants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX circle_integration_refresh_families_expiry_idx
ON circle_integration_refresh_families(expires_at, revoked_at);

CREATE TABLE circle_integration_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  family_id TEXT NOT NULL REFERENCES circle_integration_refresh_families(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE INDEX circle_integration_refresh_tokens_family_idx
ON circle_integration_refresh_tokens(family_id);

ALTER TABLE circle_integration_tokens
ADD COLUMN refresh_family_id TEXT REFERENCES circle_integration_refresh_families(id) ON DELETE CASCADE;

CREATE INDEX circle_integration_tokens_refresh_family_idx
ON circle_integration_tokens(refresh_family_id);
