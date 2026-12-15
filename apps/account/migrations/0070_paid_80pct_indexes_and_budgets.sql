-- Spec 17: Cloudflare Workers Paid 80% optimization — missing indexes, daily budgets, and global media usage tracking

CREATE INDEX IF NOT EXISTS circles_deletion_due_idx
  ON circles(deletion_requested_at)
  WHERE status = 'deletion_requested' AND deletion_requested_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS users_deletion_due_idx
  ON users(deletion_requested_at)
  WHERE status = 'deletion_requested' AND deletion_requested_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS users_inactive_email_idx
  ON users(email)
  WHERE status <> 'active';

CREATE INDEX IF NOT EXISTS work_language_sync_pending_idx
  ON work_language_sync(last_attempt_at, work_id)
  WHERE write_active = 0 AND (banner_ack_revision < revision OR logset_ack_revision < revision);

CREATE INDEX IF NOT EXISTS email_change_requests_pending_expiry_idx
  ON email_change_requests(expires_at)
  WHERE consumed_at IS NULL;

CREATE INDEX IF NOT EXISTS audit_logs_created_idx
  ON audit_logs(created_at);

CREATE INDEX IF NOT EXISTS circle_api_mcp_usage_period_prune_idx
  ON circle_api_mcp_usage(period);

CREATE TABLE IF NOT EXISTS resource_daily_budgets (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  used_units INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, metric)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS account_media_usage (
  r2_key TEXT PRIMARY KEY,
  size_bytes INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
