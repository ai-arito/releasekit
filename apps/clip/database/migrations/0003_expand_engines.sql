-- Expand supported engines on error_issues and error_events from 2 to 7:
-- rpgmaker, tyrano, unity, godot, unreal, web, custom.
-- Copy all dependent tables BEFORE dropping error_issues so ON DELETE CASCADE never wipes existing rows.

CREATE TABLE error_issues_new (
  id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  engine TEXT NOT NULL CHECK (engine IN ('rpgmaker', 'tyrano', 'unity', 'godot', 'unreal', 'web', 'custom')),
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
  plain_title TEXT,
  plain_summary TEXT,
  ai_explained_at INTEGER,
  ai_summary_source TEXT CHECK (ai_summary_source IN ('rule', 'ai')),
  UNIQUE(project_id, fingerprint)
);

CREATE TABLE error_events_new (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES error_issues_new(id) ON DELETE CASCADE,
  circle_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  external_revision INTEGER NOT NULL DEFAULT 1,
  engine TEXT NOT NULL CHECK (engine IN ('rpgmaker', 'tyrano', 'unity', 'godot', 'unreal', 'web', 'custom')),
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

CREATE TABLE error_issue_reporters_new (
  issue_id TEXT NOT NULL REFERENCES error_issues_new(id) ON DELETE CASCADE,
  reporter_hash TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (issue_id, reporter_hash)
);

INSERT INTO error_issues_new (
  id, circle_id, project_id, fingerprint, engine, status,
  error_name, message, title, culprit,
  sample_stack, sample_frames_json, sample_context_json, sample_breadcrumbs_json,
  occurrence_count, event_count, affected_users_count,
  first_version, latest_version, first_seen_at, last_seen_at, resolved_at,
  note, created_at, updated_at,
  plain_title, plain_summary, ai_explained_at, ai_summary_source
)
SELECT
  id, circle_id, project_id, fingerprint, engine, status,
  error_name, message, title, culprit,
  sample_stack, sample_frames_json, sample_context_json, sample_breadcrumbs_json,
  occurrence_count, event_count, affected_users_count,
  first_version, latest_version, first_seen_at, last_seen_at, resolved_at,
  note, created_at, updated_at,
  plain_title, plain_summary, ai_explained_at, ai_summary_source
FROM error_issues;

INSERT INTO error_events_new (
  id, issue_id, circle_id, project_id, external_id, external_revision,
  engine, engine_version, error_name, message, stack, frames_json,
  game_version, platform, user_agent, engine_context_json, breadcrumbs_json,
  occurrences, reporter_hash, occurred_at, received_at
)
SELECT
  id, issue_id, circle_id, project_id, external_id, external_revision,
  engine, engine_version, error_name, message, stack, frames_json,
  game_version, platform, user_agent, engine_context_json, breadcrumbs_json,
  occurrences, reporter_hash, occurred_at, received_at
FROM error_events;

INSERT INTO error_issue_reporters_new (
  issue_id, reporter_hash, first_seen_at, last_seen_at
)
SELECT
  issue_id, reporter_hash, first_seen_at, last_seen_at
FROM error_issue_reporters;

DROP TABLE error_issue_reporters;
DROP TABLE error_events;
DROP TABLE error_issues;

ALTER TABLE error_issues_new RENAME TO error_issues;
ALTER TABLE error_events_new RENAME TO error_events;
ALTER TABLE error_issue_reporters_new RENAME TO error_issue_reporters;

CREATE INDEX IF NOT EXISTS idx_error_issues_project_status_last ON error_issues(project_id, status, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_error_issues_project_last ON error_issues(project_id, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_error_issues_project_occurrences ON error_issues(project_id, occurrence_count DESC, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_error_issues_project_users ON error_issues(project_id, affected_users_count DESC, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_error_issues_circle ON error_issues(circle_id, project_id);
CREATE INDEX IF NOT EXISTS idx_error_issues_ai_explained ON error_issues(ai_summary_source, ai_explained_at);
CREATE INDEX IF NOT EXISTS idx_error_events_issue_received ON error_events(issue_id, received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_error_events_project_received ON error_events(project_id, received_at DESC, id DESC);
