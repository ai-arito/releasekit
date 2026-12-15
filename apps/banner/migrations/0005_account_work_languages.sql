CREATE TABLE work_language_settings (
  work_id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL,
  primary_locale TEXT NOT NULL,
  locales_json TEXT NOT NULL CHECK (json_valid(locales_json)),
  updated_at INTEGER NOT NULL
);

INSERT INTO work_language_settings (work_id, circle_id, primary_locale, locales_json, updated_at)
SELECT
  work.work_id,
  work.circle_id,
  (
    SELECT language.locale
    FROM circle_languages language
    WHERE language.circle_id = work.circle_id AND language.is_default = 1
  ),
  (
    SELECT json_group_array(ordered.locale)
    FROM (
      SELECT language.locale
      FROM circle_languages language
      WHERE language.circle_id = work.circle_id
      ORDER BY language.is_default DESC, language.locale
    ) ordered
  ),
  unixepoch() * 1000
FROM (
  SELECT DISTINCT work_id, circle_id
  FROM banners
  WHERE scope = 'work' AND work_id IS NOT NULL
) work
WHERE EXISTS (
  SELECT 1 FROM circle_languages language WHERE language.circle_id = work.circle_id
);

DROP TABLE circle_languages;
