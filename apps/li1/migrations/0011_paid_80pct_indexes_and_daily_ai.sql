-- Spec 17: Cloudflare Workers Paid 80% ceiling optimization (li1).
-- 1. Indexes for scheduled sessions and link_audit cleanup without full table scans.
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS sessions_revoked_idx ON sessions(revoked_at) WHERE revoked_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS link_audit_created_idx ON link_audit(created_at);

-- 2. Daily Workers AI input token budget table (2,400 Neurons/day = 110,000 tokens/day ceiling).
CREATE TABLE IF NOT EXISTS ai_search_daily_usage (
  day TEXT PRIMARY KEY,
  input_tokens INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
