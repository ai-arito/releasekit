-- Additive migration: Cloudflare Workers Paid 80% budget governor tables, R2 GC queue, normalized symbol lookup columns, and Cron indexes.

CREATE TABLE IF NOT EXISTS resource_daily_budgets (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  used_units INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, metric)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS resource_monthly_budgets (
  month TEXT NOT NULL,
  metric TEXT NOT NULL,
  used_units INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, metric)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS r2_deletion_queue (
  bucket TEXT NOT NULL CHECK (bucket IN ('ingest_raw', 'events', 'symbols')),
  r2_key TEXT NOT NULL,
  enqueued_at INTEGER NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, r2_key)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_r2_del_enqueued
  ON r2_deletion_queue (enqueued_at ASC);

CREATE TABLE IF NOT EXISTS r2_storage_usage (
  bucket TEXT PRIMARY KEY,
  total_bytes INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

INSERT OR IGNORE INTO r2_storage_usage (bucket, total_bytes)
VALUES
  ('ingest_raw', 0),
  ('events', 0),
  (
    'symbols',
    COALESCE((SELECT SUM(size_bytes) FROM debug_files), 0)
      + COALESCE((SELECT SUM(size_bytes) FROM symbol_upload_chunks), 0)
  );

ALTER TABLE debug_files ADD COLUMN debug_id_norm TEXT;
ALTER TABLE debug_files ADD COLUMN code_id_norm TEXT;

UPDATE debug_files
SET debug_id_norm = REPLACE(LOWER(debug_id), '-', ''),
    code_id_norm = REPLACE(LOWER(COALESCE(code_id, '')), '-', '');

CREATE INDEX IF NOT EXISTS idx_debug_files_proj_did_norm
  ON debug_files (project_id, file_type, debug_id_norm, uploaded_at DESC);

CREATE INDEX IF NOT EXISTS idx_debug_files_proj_cid_norm
  ON debug_files (project_id, file_type, code_id_norm, uploaded_at DESC);

ALTER TABLE project_settings ADD COLUMN last_symbol_uploaded_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE error_events ADD COLUMN r2_event_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE error_events ADD COLUMN r2_minidump_bytes INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_sso_flows_expires ON sso_flows (expires_at);
CREATE INDEX IF NOT EXISTS idx_error_events_received ON error_events (received_at);
CREATE INDEX IF NOT EXISTS idx_error_issues_status_last_seen ON error_issues (status, last_seen_at);
CREATE INDEX IF NOT EXISTS idx_releases_last_seen ON releases (last_seen_at);
CREATE INDEX IF NOT EXISTS idx_issue_hourly_bucket_hour ON issue_hourly_buckets (bucket_hour);
