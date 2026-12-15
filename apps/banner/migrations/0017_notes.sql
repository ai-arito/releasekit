CREATE TABLE notes (
  circle_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('circle', 'work')),
  target_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  created_by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (circle_id, scope, target_id),
  CHECK ((scope = 'circle' AND target_id = circle_id) OR scope = 'work')
);
CREATE INDEX notes_circle ON notes(circle_id);
