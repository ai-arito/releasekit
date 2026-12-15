PRAGMA foreign_keys = ON;

CREATE TABLE changelog_outputs (
  id TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE CHECK (length(public_id) = 16),
  circle_id TEXT NOT NULL,
  circle_name TEXT NOT NULL,
  circle_slug TEXT NOT NULL,
  work_id TEXT NOT NULL,
  work_name TEXT NOT NULL,
  work_slug TEXT NOT NULL,
  name TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX changelog_outputs_circle_work_idx
ON changelog_outputs(circle_id, work_id, created_at DESC);

CREATE TABLE changelog_entries (
  id TEXT PRIMARY KEY,
  output_id TEXT NOT NULL REFERENCES changelog_outputs(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  title TEXT,
  content TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  created_by_user_id TEXT NOT NULL,
  updated_by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX changelog_entries_output_published_idx
ON changelog_entries(output_id, published_at DESC, created_at DESC);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  account_session_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX sessions_user_active_idx
ON sessions(user_id, revoked_at, expires_at);

CREATE TABLE sso_flows (
  state_hash TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  return_to TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX sso_flows_expiry_idx
ON sso_flows(expires_at);
