CREATE TABLE publication_revision (id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL);
INSERT INTO publication_revision VALUES (1, 1);
CREATE TRIGGER banners_publication_insert AFTER INSERT ON banners
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER banners_publication_update AFTER UPDATE ON banners
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER banners_publication_delete AFTER DELETE ON banners
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER banner_variants_publication_insert AFTER INSERT ON banner_variants
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER banner_variants_publication_update AFTER UPDATE ON banner_variants
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER banner_variants_publication_delete AFTER DELETE ON banner_variants
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER work_language_settings_publication_insert AFTER INSERT ON work_language_settings
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER work_language_settings_publication_update AFTER UPDATE ON work_language_settings
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER work_language_settings_publication_delete AFTER DELETE ON work_language_settings
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
