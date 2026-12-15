CREATE TABLE account_work_contexts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  circle_id TEXT,
  work_id TEXT,
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at INTEGER NOT NULL,
  CHECK (circle_id IS NOT NULL OR work_id IS NULL)
);
