CREATE TABLE publication_revision (id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL);
INSERT INTO publication_revision VALUES (1, 1);
CREATE TRIGGER links_publication_insert AFTER INSERT ON links
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER links_publication_update AFTER UPDATE ON links
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
CREATE TRIGGER links_publication_delete AFTER DELETE ON links
BEGIN UPDATE publication_revision SET revision = revision + 1 WHERE id = 1; END;
