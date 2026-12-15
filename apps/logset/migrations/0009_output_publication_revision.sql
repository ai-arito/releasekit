DROP TRIGGER changelog_outputs_publication_insert;
DROP TRIGGER changelog_outputs_publication_update;
DROP TRIGGER changelog_outputs_publication_delete;
DROP TRIGGER changelog_entries_publication_insert;
DROP TRIGGER changelog_entries_publication_update;
DROP TRIGGER changelog_entries_publication_delete;
DROP TRIGGER changelog_entry_localizations_publication_insert;
DROP TRIGGER changelog_entry_localizations_publication_update;
DROP TRIGGER changelog_entry_localizations_publication_delete;
DROP TABLE publication_revision;
ALTER TABLE changelog_outputs ADD COLUMN publication_revision INTEGER NOT NULL DEFAULT 1;
CREATE TRIGGER changelog_outputs_publication_update
AFTER UPDATE OF primary_locale, enabled_locales_json, update_types_json, optional_fields_json ON changelog_outputs
BEGIN UPDATE changelog_outputs SET publication_revision = publication_revision + 1 WHERE id = NEW.id; END;
CREATE TRIGGER changelog_entries_publication_insert AFTER INSERT ON changelog_entries
BEGIN UPDATE changelog_outputs SET publication_revision = publication_revision + 1 WHERE id = NEW.output_id; END;
CREATE TRIGGER changelog_entries_publication_update AFTER UPDATE ON changelog_entries
BEGIN
  UPDATE changelog_outputs SET publication_revision = publication_revision + 1 WHERE id IN (OLD.output_id, NEW.output_id);
END;
CREATE TRIGGER changelog_entries_publication_delete AFTER DELETE ON changelog_entries
BEGIN UPDATE changelog_outputs SET publication_revision = publication_revision + 1 WHERE id = OLD.output_id; END;
CREATE TRIGGER changelog_entry_localizations_publication_insert AFTER INSERT ON changelog_entry_localizations
BEGIN
  UPDATE changelog_outputs SET publication_revision = publication_revision + 1
  WHERE id = (SELECT output_id FROM changelog_entries WHERE id = NEW.entry_id);
END;
CREATE TRIGGER changelog_entry_localizations_publication_update AFTER UPDATE ON changelog_entry_localizations
BEGIN
  UPDATE changelog_outputs SET publication_revision = publication_revision + 1
  WHERE id IN (
    SELECT output_id FROM changelog_entries WHERE id IN (OLD.entry_id, NEW.entry_id)
  );
END;
CREATE TRIGGER changelog_entry_localizations_publication_delete AFTER DELETE ON changelog_entry_localizations
BEGIN
  UPDATE changelog_outputs SET publication_revision = publication_revision + 1
  WHERE id = (SELECT output_id FROM changelog_entries WHERE id = OLD.entry_id);
END;
