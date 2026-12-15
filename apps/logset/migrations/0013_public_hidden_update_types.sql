ALTER TABLE changelog_outputs
ADD COLUMN hidden_public_update_types_json TEXT NOT NULL DEFAULT '[]';

DROP TRIGGER changelog_outputs_publication_update;

CREATE TRIGGER changelog_outputs_publication_update
AFTER UPDATE OF primary_locale, enabled_locales_json, update_types_json, optional_fields_json, hidden_public_update_types_json ON changelog_outputs
BEGIN UPDATE changelog_outputs SET publication_revision = publication_revision + 1 WHERE id = NEW.id; END;
