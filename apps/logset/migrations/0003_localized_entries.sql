ALTER TABLE changelog_outputs ADD COLUMN primary_locale TEXT NOT NULL DEFAULT 'ja-JP';
ALTER TABLE changelog_outputs ADD COLUMN enabled_locales_json TEXT NOT NULL DEFAULT '["ja-JP"]' CHECK (json_valid(enabled_locales_json));
ALTER TABLE changelog_outputs ADD COLUMN optional_fields_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(optional_fields_json));

ALTER TABLE changelog_entries RENAME TO changelog_entries_before_localization;

CREATE TABLE changelog_entries (
  id TEXT PRIMARY KEY,
  output_id TEXT NOT NULL REFERENCES changelog_outputs(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  update_type TEXT CHECK (update_type IN ('feature', 'improvement', 'fix', 'balance', 'content', 'maintenance', 'security')),
  platforms_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(platforms_json)),
  release_channel TEXT CHECK (release_channel IN ('stable', 'beta', 'alpha', 'test')),
  published_at INTEGER NOT NULL,
  created_by_user_id TEXT NOT NULL,
  updated_by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO changelog_entries
  (id, output_id, version, published_at, created_by_user_id, updated_by_user_id, created_at, updated_at)
SELECT id, output_id, version, published_at, created_by_user_id, updated_by_user_id, created_at, updated_at
FROM changelog_entries_before_localization;

CREATE TABLE changelog_entry_localizations (
  entry_id TEXT NOT NULL REFERENCES changelog_entries(id) ON DELETE CASCADE,
  locale TEXT NOT NULL,
  title TEXT,
  content TEXT NOT NULL,
  PRIMARY KEY (entry_id, locale)
);

INSERT INTO changelog_entry_localizations (entry_id, locale, title, content)
SELECT id, 'ja-JP', title, content
FROM changelog_entries_before_localization;

DROP TABLE changelog_entries_before_localization;

CREATE INDEX changelog_entries_output_published_idx
ON changelog_entries(output_id, published_at DESC, created_at DESC);

CREATE INDEX changelog_entry_localizations_locale_idx
ON changelog_entry_localizations(locale, entry_id);
