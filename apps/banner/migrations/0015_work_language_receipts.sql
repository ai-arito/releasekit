-- Durable language receipts and a fence for legacy locale writers.
-- DDL only: existing settings are neither rewritten nor seeded.
CREATE TABLE work_language_receipts (
  work_id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
  operation_id TEXT,
  primary_locale TEXT NOT NULL,
  locales_json TEXT NOT NULL CHECK (json_valid(locales_json) AND json_type(locales_json) = 'array'),
  payload_hash TEXT NOT NULL CHECK (length(payload_hash) = 64 AND payload_hash NOT GLOB '*[^0-9a-f]*'),
  write_active INTEGER NOT NULL DEFAULT 0 CHECK (write_active IN (0, 1)),
  applied_at INTEGER NOT NULL,
  cache_pending INTEGER NOT NULL DEFAULT 0 CHECK (cache_pending IN (0, 1)),
  cache_last_attempt_at INTEGER NOT NULL DEFAULT 0,
  CHECK ((revision = 0 AND operation_id IS NULL) OR (revision > 0 AND operation_id IS NOT NULL AND length(operation_id) = 36))
);
CREATE INDEX work_language_receipts_cache_retry_idx
ON work_language_receipts(cache_pending, cache_last_attempt_at, work_id);

CREATE TRIGGER work_language_receipts_monotone
BEFORE UPDATE OF revision, operation_id, circle_id, primary_locale, locales_json, payload_hash ON work_language_receipts
WHEN NEW.revision < OLD.revision OR NEW.circle_id <> OLD.circle_id
  OR (NEW.revision = OLD.revision AND (
    NEW.operation_id IS NOT OLD.operation_id OR NEW.payload_hash <> OLD.payload_hash
    OR NEW.primary_locale <> OLD.primary_locale OR NEW.locales_json <> OLD.locales_json))
BEGIN SELECT RAISE(ABORT, 'WORK_LANGUAGE_RECEIPT_IDENTITY'); END;

CREATE TRIGGER work_language_receipts_scope
BEFORE INSERT ON work_language_receipts
WHEN EXISTS (SELECT 1 FROM work_language_settings WHERE work_id = NEW.work_id AND circle_id <> NEW.circle_id)
  OR EXISTS (SELECT 1 FROM banners WHERE work_id = NEW.work_id AND circle_id <> NEW.circle_id)
BEGIN SELECT RAISE(ABORT, 'WORK_CIRCLE_MISMATCH'); END;

CREATE TRIGGER work_language_settings_v2_fence_insert
BEFORE INSERT ON work_language_settings
WHEN NOT EXISTS (
  SELECT 1 FROM work_language_receipts receipt
  WHERE receipt.work_id = NEW.work_id AND receipt.circle_id = NEW.circle_id AND receipt.write_active = 1
    AND receipt.primary_locale = NEW.primary_locale AND receipt.locales_json = NEW.locales_json
)
BEGIN SELECT RAISE(ABORT, 'WORK_LANGUAGE_V2_REQUIRED'); END;

CREATE TRIGGER work_language_settings_v2_fence_update
BEFORE UPDATE OF primary_locale, locales_json, circle_id ON work_language_settings
WHEN OLD.circle_id <> NEW.circle_id OR NOT EXISTS (
  SELECT 1 FROM work_language_receipts receipt
  WHERE receipt.work_id = NEW.work_id AND receipt.circle_id = NEW.circle_id AND receipt.write_active = 1
    AND receipt.primary_locale = NEW.primary_locale AND receipt.locales_json = NEW.locales_json
)
BEGIN SELECT RAISE(ABORT, 'WORK_LANGUAGE_V2_REQUIRED'); END;

CREATE TRIGGER work_language_receipts_finish
BEFORE UPDATE OF write_active ON work_language_receipts
WHEN OLD.write_active = 1 AND NEW.write_active = 0 AND NOT EXISTS (
  SELECT 1 FROM work_language_settings settings
  WHERE settings.work_id = NEW.work_id AND settings.circle_id = NEW.circle_id
    AND settings.primary_locale = NEW.primary_locale AND settings.locales_json = NEW.locales_json
)
BEGIN SELECT RAISE(ABORT, 'WORK_LANGUAGE_RECEIPT_INCOMPLETE'); END;

-- Receipt flag AND PR52's local live/CAS guard must predicate EVERY language-apply
-- variant/banner/cache-mutation statement. Receipt identity alone does not fix PR52.
