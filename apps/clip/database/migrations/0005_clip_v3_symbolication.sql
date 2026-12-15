-- Clip v3 Phase 2: Native Crash Unwinding & Full Symbolication
-- 100% additive and non-destructive: preserves all existing rows in
-- project_settings, debug_files, error_issues, error_events, and releases.

CREATE TABLE IF NOT EXISTS symbol_upload_chunks (
  project_id TEXT NOT NULL,
  sha1 TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, sha1)
);
CREATE INDEX IF NOT EXISTS idx_symbol_chunks_uploaded ON symbol_upload_chunks(uploaded_at);

-- Privacy-first minidump handling & public symbol server toggle on project_settings
ALTER TABLE project_settings ADD COLUMN retain_raw_minidump INTEGER NOT NULL DEFAULT 0 CHECK (retain_raw_minidump IN (0, 1));
ALTER TABLE project_settings ADD COLUMN use_public_symbols INTEGER NOT NULL DEFAULT 1 CHECK (use_public_symbols IN (0, 1));

-- Additional indexes on debug_files for fast Symbolicator lookup by debug_id / code_id
CREATE INDEX IF NOT EXISTS idx_debug_files_project_norm ON debug_files(project_id, debug_id);
CREATE INDEX IF NOT EXISTS idx_debug_files_project_code ON debug_files(project_id, code_id);
