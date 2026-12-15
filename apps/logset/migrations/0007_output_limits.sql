CREATE TRIGGER changelog_entry_limit BEFORE INSERT ON changelog_entries
WHEN (SELECT COUNT(*) FROM changelog_entries WHERE output_id = NEW.output_id) >= 1000
BEGIN SELECT RAISE(ABORT, 'CHANGELOG_LIMIT_REACHED'); END;
CREATE TRIGGER changelog_bytes_insert AFTER INSERT ON changelog_entry_localizations
WHEN (SELECT COALESCE(SUM(length(CAST(l.content AS BLOB)) + length(CAST(COALESCE(l.title, '') AS BLOB))), 0)
 FROM changelog_entry_localizations l JOIN changelog_entries e ON e.id = l.entry_id
 WHERE e.output_id = (SELECT output_id FROM changelog_entries WHERE id = NEW.entry_id)) > 10485760
BEGIN SELECT RAISE(ABORT, 'CHANGELOG_LIMIT_REACHED'); END;
CREATE TRIGGER changelog_bytes_update AFTER UPDATE ON changelog_entry_localizations
WHEN (SELECT COALESCE(SUM(length(CAST(l.content AS BLOB)) + length(CAST(COALESCE(l.title, '') AS BLOB))), 0)
 FROM changelog_entry_localizations l JOIN changelog_entries e ON e.id = l.entry_id
 WHERE e.output_id = (SELECT output_id FROM changelog_entries WHERE id = NEW.entry_id)) > 10485760
BEGIN SELECT RAISE(ABORT, 'CHANGELOG_LIMIT_REACHED'); END;
