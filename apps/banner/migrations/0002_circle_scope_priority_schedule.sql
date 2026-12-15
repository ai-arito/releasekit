CREATE TABLE banners_next (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('circle', 'work')),
  circle_id TEXT NOT NULL,
  work_id TEXT,
  destination_url TEXT NOT NULL,
  media_key TEXT NOT NULL UNIQUE,
  media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
  content_type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  priority INTEGER NOT NULL CHECK (priority BETWEEN 0 AND 9999),
  starts_at INTEGER,
  ends_at INTEGER,
  created_by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (scope = 'circle' AND work_id IS NULL)
    OR (scope = 'work' AND work_id IS NOT NULL)
  ),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at)
);

INSERT INTO banners_next (
  id, scope, circle_id, work_id, destination_url, media_key, media_type, content_type,
  file_name, byte_size, priority, starts_at, ends_at, created_by_user_id, created_at, updated_at
)
SELECT
  id, 'work', circle_id, work_id, destination_url, media_key, media_type, content_type,
  file_name, byte_size, 100, NULL, NULL, created_by_user_id, created_at, updated_at
FROM banners;

DROP TABLE banners;
ALTER TABLE banners_next RENAME TO banners;

CREATE INDEX banners_work_priority_idx
ON banners(work_id, priority, created_at DESC)
WHERE scope = 'work';

CREATE INDEX banners_circle_priority_idx
ON banners(circle_id, priority, created_at DESC)
WHERE scope = 'circle';
