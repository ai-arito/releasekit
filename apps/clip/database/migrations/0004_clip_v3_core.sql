-- Clip v3 Phase 1: Sentry Wire Protocol Core, Multi-DSN project_keys,
-- Release Health (releases), Debug Symbols (debug_files), and v3 issue/event metadata.
-- 100% additive and non-destructive: existing rows in error_issues, error_events,
-- error_issue_reporters, and project_settings are fully preserved.

CREATE TABLE IF NOT EXISTS project_keys (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  circle_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'default',
  public_key_enc TEXT NOT NULL,
  public_key_digest TEXT NOT NULL UNIQUE,
  public_key_hint TEXT NOT NULL,
  environment_default TEXT NOT NULL DEFAULT 'production',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_project_keys_project ON project_keys(project_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_project_keys_digest ON project_keys(project_id, public_key_digest);

CREATE TABLE IF NOT EXISTS releases (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  circle_id TEXT NOT NULL,
  version TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'production',
  logset_entry_id TEXT,
  commit_sha TEXT,
  sessions_total INTEGER NOT NULL DEFAULT 0,
  sessions_crashed INTEGER NOT NULL DEFAULT 0,
  sessions_errored INTEGER NOT NULL DEFAULT 0,
  sessions_abnormal INTEGER NOT NULL DEFAULT 0,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  UNIQUE(project_id, version, environment)
);
CREATE INDEX IF NOT EXISTS idx_releases_project_last ON releases(project_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS debug_files (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  circle_id TEXT NOT NULL,
  debug_id TEXT NOT NULL,
  code_id TEXT,
  file_type TEXT NOT NULL CHECK (file_type IN ('pdb','pe','dsym','elf','breakpad','sourcemap','proguard','il2cpp_map')),
  arch TEXT,
  object_name TEXT NOT NULL DEFAULT '',
  release TEXT NOT NULL DEFAULT '',
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  uploaded_at INTEGER NOT NULL,
  UNIQUE(project_id, debug_id, file_type)
);
CREATE INDEX IF NOT EXISTS idx_debug_files_project_debug ON debug_files(project_id, debug_id);
CREATE INDEX IF NOT EXISTS idx_debug_files_project_release ON debug_files(project_id, release, object_name);

-- Additive columns on error_issues (existing status CHECK ('open','resolved','ignored') is preserved).
-- Regression is represented by status = 'open' AND regressed_at IS NOT NULL.
ALTER TABLE error_issues ADD COLUMN grouping_version INTEGER NOT NULL DEFAULT 2;
ALTER TABLE error_issues ADD COLUMN crash_category TEXT NOT NULL DEFAULT 'managed_error' CHECK (crash_category IN ('native_crash','gpu_driver_crash','oom_crash','anr_freeze','managed_error','asset_or_save_error'));
ALTER TABLE error_issues ADD COLUMN level TEXT NOT NULL DEFAULT 'error' CHECK (level IN ('fatal','error','warning','info'));
ALTER TABLE error_issues ADD COLUMN handled INTEGER NOT NULL DEFAULT 0 CHECK (handled IN (0, 1));
ALTER TABLE error_issues ADD COLUMN environment TEXT NOT NULL DEFAULT 'production';
ALTER TABLE error_issues ADD COLUMN resolved_in_release TEXT;
ALTER TABLE error_issues ADD COLUMN regressed_at INTEGER;
ALTER TABLE error_issues ADD COLUMN symbolication_status TEXT NOT NULL DEFAULT 'not_needed' CHECK (symbolication_status IN ('not_needed','pending','symbolized','missing_symbols','failed'));
ALTER TABLE error_issues ADD COLUMN missing_debug_ids_json TEXT NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS idx_error_issues_project_env_cat ON error_issues(project_id, environment, crash_category, last_seen_at DESC);

-- Additive columns on error_events.
ALTER TABLE error_events ADD COLUMN environment TEXT NOT NULL DEFAULT 'production';
ALTER TABLE error_events ADD COLUMN os_name TEXT NOT NULL DEFAULT '';
ALTER TABLE error_events ADD COLUMN os_version TEXT NOT NULL DEFAULT '';
ALTER TABLE error_events ADD COLUMN gpu_name TEXT NOT NULL DEFAULT '';
ALTER TABLE error_events ADD COLUMN crash_category TEXT NOT NULL DEFAULT 'managed_error';
ALTER TABLE error_events ADD COLUMN level TEXT NOT NULL DEFAULT 'error';
ALTER TABLE error_events ADD COLUMN handled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE error_events ADD COLUMN has_minidump INTEGER NOT NULL DEFAULT 0;
ALTER TABLE error_events ADD COLUMN has_attachments INTEGER NOT NULL DEFAULT 0;
ALTER TABLE error_events ADD COLUMN symbolication_status TEXT NOT NULL DEFAULT 'not_needed';
ALTER TABLE error_events ADD COLUMN r2_event_key TEXT;
ALTER TABLE error_events ADD COLUMN r2_minidump_key TEXT;
ALTER TABLE error_events ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]';
