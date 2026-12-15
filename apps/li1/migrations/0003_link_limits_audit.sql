CREATE TRIGGER links_circle_limit BEFORE INSERT ON links
WHEN (SELECT COUNT(*) FROM links WHERE circle_id = NEW.circle_id) >= 10000
BEGIN SELECT RAISE(ABORT, 'LINK_LIMIT_REACHED'); END;
CREATE TABLE link_audit (
 id TEXT PRIMARY KEY, link_id TEXT NOT NULL, circle_id TEXT NOT NULL,
 actor_user_id TEXT NOT NULL, action TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX link_audit_circle_created ON link_audit(circle_id, created_at);
