-- Only explicit new language saves create heads. Existing settings are never seeded or rewritten.
CREATE TABLE work_language_sync (
  work_id TEXT PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  operation_id TEXT NOT NULL CHECK (length(operation_id) = 36),
  primary_locale TEXT NOT NULL,
  locales_json TEXT NOT NULL CHECK (json_valid(locales_json) AND json_type(locales_json) = 'array'),
  payload_hash TEXT NOT NULL CHECK (length(payload_hash) = 64 AND payload_hash NOT GLOB '*[^0-9a-f]*'),
  write_active INTEGER NOT NULL DEFAULT 0 CHECK (write_active IN (0, 1)),
  banner_ack_revision INTEGER NOT NULL DEFAULT 0 CHECK (banner_ack_revision BETWEEN 0 AND revision),
  logset_ack_revision INTEGER NOT NULL DEFAULT 0 CHECK (logset_ack_revision BETWEEN 0 AND revision),
  banner_error_code TEXT CHECK (banner_error_code IN ('PENDING', 'UNAVAILABLE', 'TIMEOUT', 'INVALID_RESPONSE', 'CONFLICT', 'CACHE_PENDING', 'SUPERSEDED')),
  logset_error_code TEXT CHECK (logset_error_code IN ('PENDING', 'UNAVAILABLE', 'TIMEOUT', 'INVALID_RESPONSE', 'CONFLICT', 'SUPERSEDED')),
  last_attempt_at INTEGER NOT NULL DEFAULT 0,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  committed_at INTEGER NOT NULL
);
CREATE INDEX work_language_sync_retry_idx ON work_language_sync(last_attempt_at, work_id);

CREATE TRIGGER work_language_sync_monotone
BEFORE UPDATE OF work_id, circle_id, revision, operation_id, primary_locale, locales_json, payload_hash ON work_language_sync
WHEN NEW.work_id <> OLD.work_id OR NEW.circle_id <> OLD.circle_id OR NEW.revision < OLD.revision
  OR (NEW.revision = OLD.revision AND (NEW.operation_id <> OLD.operation_id OR NEW.payload_hash <> OLD.payload_hash
    OR NEW.primary_locale <> OLD.primary_locale OR NEW.locales_json <> OLD.locales_json))
BEGIN SELECT RAISE(ABORT, 'WORK_LANGUAGE_SYNC_IDENTITY'); END;

-- Stage and finish must be in the same fixed D1 batch as the settings and audit writes.
CREATE TRIGGER works_language_v2_fence_update
BEFORE UPDATE OF primary_locale, enabled_locales_json ON works
WHEN NOT EXISTS (
  SELECT 1 FROM work_language_sync sync
  WHERE sync.work_id = NEW.id AND sync.circle_id = NEW.circle_id AND sync.write_active = 1
    AND sync.primary_locale = NEW.primary_locale AND sync.locales_json = NEW.enabled_locales_json
)
BEGIN SELECT RAISE(ABORT, 'WORK_LANGUAGE_V2_REQUIRED'); END;

-- Existing creation leaves both language columns NULL; configuring them uses the shared save.
CREATE TRIGGER works_language_v2_fence_insert
BEFORE INSERT ON works
WHEN (NEW.primary_locale IS NOT NULL OR NEW.enabled_locales_json IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM work_language_sync sync
    WHERE sync.work_id = NEW.id AND sync.circle_id = NEW.circle_id AND sync.write_active = 1
      AND sync.primary_locale = NEW.primary_locale AND sync.locales_json = NEW.enabled_locales_json
  )
BEGIN SELECT RAISE(ABORT, 'WORK_LANGUAGE_V2_REQUIRED'); END;

CREATE TRIGGER work_language_sync_finish
BEFORE UPDATE OF write_active ON work_language_sync
WHEN OLD.write_active = 1 AND NEW.write_active = 0 AND NOT EXISTS (
  SELECT 1 FROM works work JOIN circles circle ON circle.id = work.circle_id
  WHERE work.id = NEW.work_id AND work.circle_id = NEW.circle_id
    AND work.status = 'active' AND circle.status = 'active'
    AND work.primary_locale = NEW.primary_locale AND work.enabled_locales_json = NEW.locales_json
)
BEGIN SELECT RAISE(ABORT, 'WORK_LANGUAGE_SYNC_INCOMPLETE'); END;
