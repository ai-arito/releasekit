-- Operator stop of one fixed URL whose destination breaks the terms. Keyed by code, so the owner cannot lift it
-- by editing, and deleting the link keeps the code from coming back. Rows are written only with `wrangler d1 execute`.
CREATE TABLE link_suspensions (
  code TEXT PRIMARY KEY CHECK (length(code) = 7),
  reason TEXT NOT NULL CHECK (length(reason) > 0),
  suspended_at INTEGER NOT NULL
);

-- A stopped code is never issued again. The message contains UNIQUE so createLink draws another code.
CREATE TRIGGER links_reject_suspended_code BEFORE INSERT ON links
WHEN EXISTS (SELECT 1 FROM link_suspensions WHERE code = NEW.code)
BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: link_suspensions.code'); END;

-- Public cache tags waiting to be purged. Writes queue the tag in the same batch as the change; the purge runs in
-- one call for every queued tag, at most once per slot (see worker/core/link-cache.ts), so bursts of changes share one purge.
CREATE TABLE cache_purges (
  tag TEXT PRIMARY KEY,
  requested_at INTEGER NOT NULL
);

-- Last time a purge call was started. Claiming the slot is one conditional UPDATE, so concurrent requests never double up.
CREATE TABLE cache_purge_slot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  attempted_at INTEGER NOT NULL
);
INSERT INTO cache_purge_slot (id, attempted_at) VALUES (1, 0);

-- Stopping or lifting a stop from the command line queues the link's tag without a second command.
-- The tag is linkCacheTag(): the code's characters as lowercase hex.
CREATE TRIGGER link_suspensions_queue_purge_insert AFTER INSERT ON link_suspensions
BEGIN
  INSERT INTO cache_purges (tag, requested_at)
  VALUES ('li1-link-' || lower(hex(NEW.code)), CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ON CONFLICT (tag) DO UPDATE SET requested_at = excluded.requested_at;
END;

CREATE TRIGGER link_suspensions_queue_purge_delete AFTER DELETE ON link_suspensions
BEGIN
  INSERT INTO cache_purges (tag, requested_at)
  VALUES ('li1-link-' || lower(hex(OLD.code)), CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ON CONFLICT (tag) DO UPDATE SET requested_at = excluded.requested_at;
END;
