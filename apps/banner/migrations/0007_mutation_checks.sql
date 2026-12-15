-- D1 batch transactions roll back when the observed revision no longer exists.
CREATE TABLE banner_mutation_checks (valid INTEGER NOT NULL CONSTRAINT BANNER_CONFLICT CHECK (valid = 1));
CREATE TABLE media_deletions (media_key TEXT PRIMARY KEY, last_attempt_at INTEGER NOT NULL DEFAULT 0);
