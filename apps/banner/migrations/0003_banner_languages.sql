CREATE TABLE circle_languages (
  circle_id TEXT NOT NULL,
  locale TEXT NOT NULL,
  is_default INTEGER NOT NULL CHECK (is_default IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (circle_id, locale)
);

CREATE UNIQUE INDEX circle_languages_default_idx
ON circle_languages(circle_id)
WHERE is_default = 1;

INSERT INTO circle_languages (circle_id, locale, is_default, created_at, updated_at)
SELECT circle_id, 'ja', 1, MIN(created_at), MAX(updated_at)
FROM banners
GROUP BY circle_id;

CREATE TABLE banners_next (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('circle', 'work')),
  circle_id TEXT NOT NULL,
  work_id TEXT,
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
  id, scope, circle_id, work_id, priority, starts_at, ends_at,
  created_by_user_id, created_at, updated_at
)
SELECT
  id, scope, circle_id, work_id, priority, starts_at, ends_at,
  created_by_user_id, created_at, updated_at
FROM banners;

CREATE TABLE banner_variants_next (
  banner_id TEXT NOT NULL,
  locale TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  media_key TEXT NOT NULL UNIQUE,
  media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
  content_type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (banner_id, locale)
);

INSERT INTO banner_variants_next (
  banner_id, locale, destination_url, media_key, media_type, content_type,
  file_name, byte_size, created_at, updated_at
)
SELECT
  id, 'ja', destination_url, media_key, media_type, content_type,
  file_name, byte_size, created_at, updated_at
FROM banners;

DROP TABLE banners;
ALTER TABLE banners_next RENAME TO banners;

CREATE TABLE banner_variants (
  banner_id TEXT NOT NULL,
  locale TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  media_key TEXT NOT NULL UNIQUE,
  media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
  content_type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (banner_id, locale),
  FOREIGN KEY (banner_id) REFERENCES banners(id) ON DELETE CASCADE
);

INSERT INTO banner_variants (
  banner_id, locale, destination_url, media_key, media_type, content_type,
  file_name, byte_size, created_at, updated_at
)
SELECT
  banner_id, locale, destination_url, media_key, media_type, content_type,
  file_name, byte_size, created_at, updated_at
FROM banner_variants_next;

DROP TABLE banner_variants_next;

CREATE INDEX banners_work_priority_idx
ON banners(work_id, priority, created_at DESC)
WHERE scope = 'work';

CREATE INDEX banners_circle_priority_idx
ON banners(circle_id, priority, created_at DESC)
WHERE scope = 'circle';

CREATE INDEX banner_variants_locale_idx
ON banner_variants(locale, banner_id);
