CREATE TABLE IF NOT EXISTS issue_fingerprint_aliases (
  project_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  target_issue_id TEXT NOT NULL REFERENCES error_issues(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_issue_fingerprint_aliases_target
  ON issue_fingerprint_aliases (target_issue_id);
