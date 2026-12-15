ALTER TABLE works ADD COLUMN primary_locale TEXT;
ALTER TABLE works ADD COLUMN enabled_locales_json TEXT
  CHECK (enabled_locales_json IS NULL OR json_valid(enabled_locales_json));

-- Existing production values imported from the current per-work logset settings.
UPDATE works
SET primary_locale = 'ja',
    enabled_locales_json = '["ja","en","ko","zh-Hans","zh-Hant"]'
WHERE id = '0f64f4c6-16be-4d8b-8133-02449ed9cfcd';

UPDATE works
SET primary_locale = 'ja',
    enabled_locales_json = '["ja","ko","en","zh-Hans","zh-Hant"]'
WHERE id = '10ef5da5-e878-49fa-b1c3-3755df9857b6';

CREATE TRIGGER works_validate_languages_on_insert
BEFORE INSERT ON works
WHEN (NEW.primary_locale IS NULL) <> (NEW.enabled_locales_json IS NULL)
  OR (
    NEW.enabled_locales_json IS NOT NULL
    AND (
      json_array_length(NEW.enabled_locales_json) NOT BETWEEN 1 AND 20
      OR NOT EXISTS (
        SELECT 1 FROM json_each(NEW.enabled_locales_json)
        WHERE value = NEW.primary_locale
      )
      OR EXISTS (
        SELECT value FROM json_each(NEW.enabled_locales_json)
        GROUP BY value HAVING COUNT(*) > 1
      )
      OR EXISTS (
        SELECT 1 FROM json_each(NEW.enabled_locales_json)
        WHERE type <> 'text' OR length(trim(value)) = 0
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'INVALID_WORK_LANGUAGES');
END;

CREATE TRIGGER works_validate_languages_on_update
BEFORE UPDATE OF primary_locale, enabled_locales_json ON works
WHEN (NEW.primary_locale IS NULL) <> (NEW.enabled_locales_json IS NULL)
  OR (
    NEW.enabled_locales_json IS NOT NULL
    AND (
      json_array_length(NEW.enabled_locales_json) NOT BETWEEN 1 AND 20
      OR NOT EXISTS (
        SELECT 1 FROM json_each(NEW.enabled_locales_json)
        WHERE value = NEW.primary_locale
      )
      OR EXISTS (
        SELECT value FROM json_each(NEW.enabled_locales_json)
        GROUP BY value HAVING COUNT(*) > 1
      )
      OR EXISTS (
        SELECT 1 FROM json_each(NEW.enabled_locales_json)
        WHERE type <> 'text' OR length(trim(value)) = 0
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'INVALID_WORK_LANGUAGES');
END;
