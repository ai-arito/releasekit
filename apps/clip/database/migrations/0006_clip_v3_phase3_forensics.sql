-- Clip v3 Phase 3 (Final Phase): Fingerprint Spike Auto-Sampling,
-- Hourly Occurrence Sparklines, Logset Release Linking, and Forensics.
-- 100% additive and non-destructive: preserves all existing rows.

CREATE TABLE IF NOT EXISTS issue_hourly_buckets (
  project_id TEXT NOT NULL,
  issue_id TEXT NOT NULL REFERENCES error_issues(id) ON DELETE CASCADE,
  bucket_hour INTEGER NOT NULL,
  occurrence_count INTEGER NOT NULL DEFAULT 0,
  sampled_dropped_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (issue_id, bucket_hour)
);
CREATE INDEX IF NOT EXISTS idx_issue_hourly_project ON issue_hourly_buckets(project_id, bucket_hour DESC);

CREATE TABLE IF NOT EXISTS issue_spike_windows (
  project_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  window_minute INTEGER NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, fingerprint, window_minute)
);
CREATE INDEX IF NOT EXISTS idx_issue_spike_window_minute ON issue_spike_windows(window_minute);

-- Logset changelog metadata on releases (complements existing logset_entry_id)
ALTER TABLE releases ADD COLUMN logset_url TEXT;
ALTER TABLE releases ADD COLUMN logset_title TEXT;

-- Fingerprint spike auto-sampling threshold (events/minute per fingerprint)
ALTER TABLE project_settings ADD COLUMN spike_threshold_per_min INTEGER NOT NULL DEFAULT 120 CHECK (spike_threshold_per_min >= 10 AND spike_threshold_per_min <= 10000);
