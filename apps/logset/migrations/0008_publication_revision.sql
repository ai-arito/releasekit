CREATE TABLE publication_revision (id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL);
INSERT INTO publication_revision VALUES (1, 1);
CREATE TRIGGER changelog_outputs_publication_insert AFTER INSERT ON changelog_outputs
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER changelog_outputs_publication_update AFTER UPDATE ON changelog_outputs
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER changelog_outputs_publication_delete AFTER DELETE ON changelog_outputs
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER changelog_entries_publication_insert AFTER INSERT ON changelog_entries
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER changelog_entries_publication_update AFTER UPDATE ON changelog_entries
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER changelog_entries_publication_delete AFTER DELETE ON changelog_entries
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER changelog_entry_localizations_publication_insert AFTER INSERT ON changelog_entry_localizations
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER changelog_entry_localizations_publication_update AFTER UPDATE ON changelog_entry_localizations
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER changelog_entry_localizations_publication_delete AFTER DELETE ON changelog_entry_localizations
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
