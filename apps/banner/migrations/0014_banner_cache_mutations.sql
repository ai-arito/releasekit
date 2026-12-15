-- Keep cache invalidation durable after the banner mutation commits. Deleted rows
-- also retain the target and observed version for an authorized same-ID retry.
CREATE TABLE banner_cache_mutations (
  banner_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('circle', 'work')),
  circle_id TEXT NOT NULL,
  work_id TEXT,
  mutation_version INTEGER NOT NULL,
  expected_updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
  pending INTEGER NOT NULL DEFAULT 1 CHECK (pending IN (0, 1)),
  last_attempt_at INTEGER NOT NULL DEFAULT 0,
  CHECK ((scope = 'circle' AND work_id IS NULL) OR (scope = 'work' AND work_id IS NOT NULL))
);

CREATE INDEX banner_cache_mutations_pending_idx ON banner_cache_mutations(pending, last_attempt_at);
