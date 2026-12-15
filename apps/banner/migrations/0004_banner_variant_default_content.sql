CREATE TABLE banner_variants_next (
  banner_id TEXT NOT NULL,
  locale TEXT NOT NULL,
  use_default_content INTEGER NOT NULL CHECK (use_default_content IN (0, 1)),
  destination_url TEXT NOT NULL,
  media_key TEXT NOT NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
  content_type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (banner_id, locale),
  FOREIGN KEY (banner_id) REFERENCES banners(id) ON DELETE CASCADE
);

INSERT INTO banner_variants_next (
  banner_id, locale, use_default_content, destination_url, media_key, media_type, content_type,
  file_name, byte_size, created_at, updated_at
)
SELECT
  banner_id, locale, 0, destination_url, media_key, media_type, content_type,
  file_name, byte_size, created_at, updated_at
FROM banner_variants;

DROP TABLE banner_variants;
ALTER TABLE banner_variants_next RENAME TO banner_variants;

CREATE INDEX banner_variants_locale_idx
ON banner_variants(locale, banner_id);

CREATE INDEX banner_variants_media_key_idx
ON banner_variants(media_key);
