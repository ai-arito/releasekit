-- Additive migration: public cache purge queue (60s unified slot) and next-publish index.
CREATE TABLE IF NOT EXISTS cache_purges (
  tag TEXT PRIMARY KEY,
  requested_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS cache_purge_slot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  attempted_at INTEGER NOT NULL
) WITHOUT ROWID;

INSERT OR IGNORE INTO cache_purge_slot (id, attempted_at) VALUES (1, 0);

CREATE INDEX IF NOT EXISTS changelog_entries_next_publish_idx
  ON changelog_entries (output_id, published_at ASC)
  WHERE status = 'published';
