-- Plain-Japanese issue title & player-impact summary (Layer 1 rule + Layer 2 Workers AI cache).
-- Non-destructive additive columns, existing rows remain NULL and are filled on read by Layer 1.

ALTER TABLE error_issues ADD COLUMN plain_title TEXT;
ALTER TABLE error_issues ADD COLUMN plain_summary TEXT;
ALTER TABLE error_issues ADD COLUMN ai_explained_at INTEGER;
ALTER TABLE error_issues ADD COLUMN ai_summary_source TEXT CHECK (ai_summary_source IN ('rule', 'ai'));

CREATE INDEX IF NOT EXISTS idx_error_issues_ai_explained ON error_issues(ai_summary_source, ai_explained_at);
