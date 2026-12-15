-- Additive migration 0009: feedback_reports table (P0-2), error_events tags/custom_contexts (P1-5), and session_dedup (P2-10).

CREATE TABLE IF NOT EXISTS feedback_reports (
  id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  associated_event_id TEXT,
  message TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  contact_email TEXT NOT NULL DEFAULT '',
  game_version TEXT NOT NULL DEFAULT '',
  environment TEXT NOT NULL DEFAULT 'production',
  engine TEXT NOT NULL DEFAULT 'custom',
  contexts_json TEXT NOT NULL DEFAULT '{}',
  tags_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  note TEXT NOT NULL DEFAULT '',
  occurred_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(project_id, external_id)
);

CREATE INDEX IF NOT EXISTS idx_feedback_reports_project_status_received
  ON feedback_reports (project_id, status, received_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_feedback_reports_project_received
  ON feedback_reports (project_id, received_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_feedback_reports_received
  ON feedback_reports (received_at);

ALTER TABLE error_events ADD COLUMN tags_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE error_events ADD COLUMN custom_contexts_json TEXT NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS session_dedup (
  project_id TEXT NOT NULL,
  sid_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, sid_hash, status)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_session_dedup_expires
  ON session_dedup (expires_at);
