-- Owner's pause, set and lifted with link.update. Separate from link_suspensions (operator stop): lifting a pause
-- never lifts an operator stop, and the owner cannot resume while the operator has stopped the code.
ALTER TABLE links ADD COLUMN paused_at INTEGER;

-- The history dialog reads one link's entries, newest first.
CREATE INDEX link_audit_link_created ON link_audit(link_id, created_at DESC);

-- Values of changes other than the destination: memo text, work id ('' for none), query forwarding ('on' / 'off'),
-- and a schedule's times as JSON. NULL on rows written before this migration.
ALTER TABLE link_audit ADD COLUMN value_before TEXT;
ALTER TABLE link_audit ADD COLUMN value_after TEXT;
-- 1 when destination_after is the whole destination (it had no query or fragment to drop), so the history can offer
-- it back as is. 0 when the recorded origin+path is only part of it; NULL on rows written before this migration.
ALTER TABLE link_audit ADD COLUMN destination_after_exact INTEGER CHECK (destination_after_exact IN (0, 1));

-- At most one scheduled switch per link. The per-minute scheduled run switches the destination at switch_at; with
-- revert_at it keeps the row (switched_at set, revert_url = the destination just before the switch) and switches back
-- then. Deleting the link (or its circle) drops the schedule.
CREATE TABLE link_schedules (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL UNIQUE REFERENCES links(id) ON DELETE CASCADE,
  circle_id TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  switch_at INTEGER NOT NULL,
  revert_at INTEGER CHECK (revert_at IS NULL OR revert_at > switch_at),
  switched_at INTEGER,
  revert_url TEXT,
  created_by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX link_schedules_switch_due ON link_schedules(switch_at) WHERE switched_at IS NULL;
CREATE INDEX link_schedules_revert_due ON link_schedules(revert_at) WHERE switched_at IS NOT NULL;
