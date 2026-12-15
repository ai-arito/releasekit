-- clip.arito v2: TyranoScript / RPG Maker dedicated Sentry-like error collector for AI.

CREATE TABLE IF NOT EXISTS sso_flows (
  state_hash TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  return_to TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  account_session_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, revoked_at);

CREATE TABLE IF NOT EXISTS project_settings (
  project_id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  ingest_token_enc TEXT NOT NULL,
  ingest_token_digest TEXT NOT NULL,
  ingest_token_hint TEXT NOT NULL,
  token_rotated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_settings_circle ON project_settings(circle_id);
CREATE INDEX IF NOT EXISTS idx_project_settings_lookup ON project_settings(project_id, ingest_token_digest);

CREATE TABLE IF NOT EXISTS error_issues (
  id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  engine TEXT NOT NULL CHECK (engine IN ('rpgmaker', 'tyrano')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  error_name TEXT NOT NULL,
  message TEXT NOT NULL,
  title TEXT NOT NULL,
  culprit TEXT NOT NULL DEFAULT '',
  sample_stack TEXT NOT NULL DEFAULT '',
  sample_frames_json TEXT NOT NULL DEFAULT '[]',
  sample_context_json TEXT NOT NULL DEFAULT '{}',
  sample_breadcrumbs_json TEXT NOT NULL DEFAULT '[]',
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  event_count INTEGER NOT NULL DEFAULT 1,
  affected_users_count INTEGER NOT NULL DEFAULT 0,
  first_version TEXT NOT NULL DEFAULT '',
  latest_version TEXT NOT NULL DEFAULT '',
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  resolved_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(project_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_error_issues_project_status_last ON error_issues(project_id, status, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_error_issues_project_last ON error_issues(project_id, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_error_issues_project_occurrences ON error_issues(project_id, occurrence_count DESC, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_error_issues_project_users ON error_issues(project_id, affected_users_count DESC, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_error_issues_circle ON error_issues(circle_id, project_id);

CREATE TABLE IF NOT EXISTS error_events (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES error_issues(id) ON DELETE CASCADE,
  circle_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  external_revision INTEGER NOT NULL DEFAULT 1,
  engine TEXT NOT NULL CHECK (engine IN ('rpgmaker', 'tyrano')),
  engine_version TEXT NOT NULL DEFAULT '',
  error_name TEXT NOT NULL,
  message TEXT NOT NULL,
  stack TEXT NOT NULL DEFAULT '',
  frames_json TEXT NOT NULL DEFAULT '[]',
  game_version TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  engine_context_json TEXT NOT NULL DEFAULT '{}',
  breadcrumbs_json TEXT NOT NULL DEFAULT '[]',
  occurrences INTEGER NOT NULL DEFAULT 1,
  reporter_hash TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  UNIQUE(project_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_error_events_issue_received ON error_events(issue_id, received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_error_events_project_received ON error_events(project_id, received_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS error_issue_reporters (
  issue_id TEXT NOT NULL REFERENCES error_issues(id) ON DELETE CASCADE,
  reporter_hash TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (issue_id, reporter_hash)
);
