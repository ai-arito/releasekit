CREATE TABLE work_media_guidance (
  work_id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('pixels', 'ratio')),
  width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 10000),
  height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 10000),
  updated_at INTEGER NOT NULL
);
CREATE INDEX work_media_guidance_circle ON work_media_guidance(circle_id);
