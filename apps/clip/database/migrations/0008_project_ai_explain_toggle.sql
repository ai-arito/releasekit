-- Additive migration: per-project toggle for Workers AI auto-summary and partial index for staged minidump cleanup.
ALTER TABLE project_settings ADD COLUMN ai_explain_enabled INTEGER NOT NULL DEFAULT 1 CHECK (ai_explain_enabled IN (0, 1));

CREATE INDEX IF NOT EXISTS idx_error_events_r2_minidump_key
  ON error_events (r2_minidump_key)
  WHERE r2_minidump_key IS NOT NULL;
