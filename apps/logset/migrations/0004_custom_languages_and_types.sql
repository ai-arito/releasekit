ALTER TABLE changelog_outputs
ADD COLUMN update_types_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(update_types_json));

PRAGMA defer_foreign_keys = true;

ALTER TABLE changelog_entry_localizations
RENAME TO changelog_entry_localizations_before_custom_types;

ALTER TABLE changelog_entries
RENAME TO changelog_entries_before_custom_types;

CREATE TABLE changelog_entries (
  id TEXT PRIMARY KEY,
  output_id TEXT NOT NULL REFERENCES changelog_outputs(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  update_type TEXT,
  platforms_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(platforms_json)),
  release_channel TEXT CHECK (release_channel IN ('stable', 'beta', 'alpha', 'test')),
  published_at INTEGER NOT NULL,
  created_by_user_id TEXT NOT NULL,
  updated_by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO changelog_entries
  (id, output_id, version, update_type, platforms_json, release_channel, published_at,
   created_by_user_id, updated_by_user_id, created_at, updated_at)
SELECT
  id,
  output_id,
  version,
  CASE update_type
    WHEN 'feature' THEN '新機能'
    WHEN 'improvement' THEN '改善'
    WHEN 'fix' THEN '不具合修正'
    WHEN 'balance' THEN 'バランス調整'
    WHEN 'content' THEN 'コンテンツ'
    WHEN 'maintenance' THEN 'メンテナンス'
    WHEN 'security' THEN 'セキュリティ'
    ELSE update_type
  END,
  platforms_json,
  release_channel,
  published_at,
  created_by_user_id,
  updated_by_user_id,
  created_at,
  updated_at
FROM changelog_entries_before_custom_types;

CREATE TABLE changelog_entry_localizations (
  entry_id TEXT NOT NULL REFERENCES changelog_entries(id) ON DELETE CASCADE,
  locale TEXT NOT NULL,
  title TEXT,
  content TEXT NOT NULL,
  PRIMARY KEY (entry_id, locale)
);

INSERT INTO changelog_entry_localizations (entry_id, locale, title, content)
SELECT entry_id, locale, title, content
FROM changelog_entry_localizations_before_custom_types;

DROP TABLE changelog_entry_localizations_before_custom_types;
DROP TABLE changelog_entries_before_custom_types;

CREATE INDEX changelog_entries_output_published_idx
ON changelog_entries(output_id, published_at DESC, created_at DESC);

CREATE INDEX changelog_entry_localizations_locale_idx
ON changelog_entry_localizations(locale, entry_id);

UPDATE changelog_outputs
SET update_types_json = (
  SELECT json_group_array(update_type)
  FROM (
    SELECT DISTINCT entry.update_type
    FROM changelog_entries AS entry
    WHERE entry.output_id = changelog_outputs.id AND entry.update_type IS NOT NULL
    ORDER BY entry.update_type
  )
);

UPDATE changelog_outputs
SET optional_fields_json = (
  SELECT json_group_array(value)
  FROM json_each(changelog_outputs.optional_fields_json)
  WHERE value <> 'updateType'
);

UPDATE changelog_outputs
SET optional_fields_json = json_insert(optional_fields_json, '$[#]', 'title')
WHERE EXISTS (
  SELECT 1
  FROM changelog_entries AS entry
  JOIN changelog_entry_localizations AS localization ON localization.entry_id = entry.id
  WHERE entry.output_id = changelog_outputs.id AND localization.title IS NOT NULL
);
