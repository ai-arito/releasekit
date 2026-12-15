PRAGMA foreign_keys = ON;

DROP TRIGGER IF EXISTS users_keep_active_circle_admin;
DROP TRIGGER IF EXISTS circle_members_keep_admin_on_delete;
DROP TRIGGER IF EXISTS invitation_redemptions_available;
DROP TRIGGER IF EXISTS invitation_redemptions_increment;

CREATE TABLE migration_0017_circle_email_domains AS SELECT * FROM circle_email_domains;
CREATE TABLE migration_0017_circle_members AS SELECT * FROM circle_members;
CREATE TABLE migration_0017_permission_groups AS SELECT * FROM permission_groups;
CREATE TABLE migration_0017_permission_group_permissions AS SELECT * FROM permission_group_permissions;
CREATE TABLE migration_0017_member_permission_groups AS SELECT * FROM member_permission_groups;
CREATE TABLE migration_0017_works AS SELECT * FROM works;
CREATE TABLE migration_0017_invitations AS SELECT * FROM invitations;
CREATE TABLE migration_0017_invitation_redemptions AS SELECT * FROM invitation_redemptions;
CREATE TABLE migration_0017_circle_entitlements AS SELECT * FROM circle_entitlements;
CREATE TABLE migration_0017_circle_integrations AS SELECT * FROM circle_integrations;
CREATE TABLE migration_0017_circle_integration_permissions AS SELECT * FROM circle_integration_permissions;
CREATE TABLE migration_0017_circle_integration_works AS SELECT * FROM circle_integration_works;
CREATE TABLE migration_0017_circle_integration_credentials AS SELECT * FROM circle_integration_credentials;
CREATE TABLE migration_0017_circle_integration_user_grants AS SELECT * FROM circle_integration_user_grants;
CREATE TABLE migration_0017_circle_integration_authorization_codes AS SELECT * FROM circle_integration_authorization_codes;
CREATE TABLE migration_0017_circle_integration_tokens AS SELECT * FROM circle_integration_tokens;
CREATE TABLE migration_0018_circle_api_mcp_usage AS SELECT * FROM circle_api_mcp_usage;
CREATE TABLE migration_0017_audit_circle_links AS
SELECT id, circle_id FROM audit_logs WHERE circle_id IS NOT NULL;

CREATE TABLE circles_next (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  icon_key TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deletion_requested', 'deleted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deletion_requested_at INTEGER
);

INSERT INTO circles_next
  (id, name, icon_key, status, created_at, updated_at, deletion_requested_at)
SELECT id, name, icon_key, status, created_at, updated_at, deletion_requested_at
FROM circles;

DROP TABLE circles;
ALTER TABLE circles_next RENAME TO circles;

DROP TABLE works;

CREATE TABLE works (
  id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  icon_key TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX works_circle_status_idx ON works(circle_id, status);
CREATE UNIQUE INDEX works_id_circle_unique ON works(id, circle_id);

INSERT INTO circle_members SELECT * FROM migration_0017_circle_members;
INSERT INTO permission_groups SELECT * FROM migration_0017_permission_groups;
INSERT INTO works
  (id, circle_id, name, icon_key, status, created_at, updated_at, deleted_at)
SELECT id, circle_id, name, icon_key, status, created_at, updated_at, deleted_at
FROM migration_0017_works;
INSERT INTO circle_email_domains SELECT * FROM migration_0017_circle_email_domains;
INSERT INTO circle_entitlements SELECT * FROM migration_0017_circle_entitlements;
INSERT INTO invitations SELECT * FROM migration_0017_invitations;
INSERT INTO circle_integrations SELECT * FROM migration_0017_circle_integrations;
INSERT INTO permission_group_permissions SELECT * FROM migration_0017_permission_group_permissions;
INSERT INTO member_permission_groups SELECT * FROM migration_0017_member_permission_groups;
INSERT INTO invitation_redemptions SELECT * FROM migration_0017_invitation_redemptions;
INSERT INTO circle_integration_permissions SELECT * FROM migration_0017_circle_integration_permissions;
INSERT INTO circle_integration_works SELECT * FROM migration_0017_circle_integration_works;
INSERT INTO circle_integration_credentials SELECT * FROM migration_0017_circle_integration_credentials;
INSERT INTO circle_integration_user_grants SELECT * FROM migration_0017_circle_integration_user_grants;
INSERT INTO circle_integration_authorization_codes SELECT * FROM migration_0017_circle_integration_authorization_codes;
INSERT INTO circle_integration_tokens SELECT * FROM migration_0017_circle_integration_tokens;
INSERT INTO circle_api_mcp_usage SELECT * FROM migration_0018_circle_api_mcp_usage;

UPDATE audit_logs
SET circle_id = (
  SELECT link.circle_id
  FROM migration_0017_audit_circle_links link
  WHERE link.id = audit_logs.id
)
WHERE id IN (SELECT id FROM migration_0017_audit_circle_links);

DROP TABLE migration_0017_circle_email_domains;
DROP TABLE migration_0017_circle_members;
DROP TABLE migration_0017_permission_groups;
DROP TABLE migration_0017_permission_group_permissions;
DROP TABLE migration_0017_member_permission_groups;
DROP TABLE migration_0017_works;
DROP TABLE migration_0017_invitations;
DROP TABLE migration_0017_invitation_redemptions;
DROP TABLE migration_0017_circle_entitlements;
DROP TABLE migration_0017_circle_integrations;
DROP TABLE migration_0017_circle_integration_permissions;
DROP TABLE migration_0017_circle_integration_works;
DROP TABLE migration_0017_circle_integration_credentials;
DROP TABLE migration_0017_circle_integration_user_grants;
DROP TABLE migration_0017_circle_integration_authorization_codes;
DROP TABLE migration_0017_circle_integration_tokens;
DROP TABLE migration_0018_circle_api_mcp_usage;
DROP TABLE migration_0017_audit_circle_links;

CREATE TRIGGER invitation_redemptions_available
BEFORE INSERT ON invitation_redemptions
WHEN NOT EXISTS (
  SELECT 1 FROM invitations
  WHERE id = NEW.invitation_id
    AND revoked_at IS NULL
    AND (expires_at IS NULL OR expires_at > unixepoch() * 1000)
    AND (max_uses IS NULL OR use_count < max_uses)
)
BEGIN
  SELECT RAISE(ABORT, 'INVITATION_UNAVAILABLE');
END;

CREATE TRIGGER invitation_redemptions_increment
AFTER INSERT ON invitation_redemptions
BEGIN
  UPDATE invitations SET use_count = use_count + 1 WHERE id = NEW.invitation_id;
END;

CREATE TRIGGER circle_members_keep_admin_on_delete
BEFORE DELETE ON circle_members
WHEN OLD.role IN ('owner', 'admin')
  AND EXISTS (SELECT 1 FROM circles WHERE id = OLD.circle_id AND status = 'active')
  AND EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id AND status = 'active')
  AND (
    SELECT COUNT(*)
    FROM circle_members member
    JOIN users user ON user.id = member.user_id
    WHERE member.circle_id = OLD.circle_id
      AND member.role IN ('owner', 'admin')
      AND user.status = 'active'
  ) <= 1
BEGIN
  SELECT RAISE(ABORT, 'LAST_ADMIN_REQUIRED');
END;

CREATE TRIGGER users_keep_active_circle_admin
BEFORE UPDATE OF status ON users
WHEN OLD.status = 'active' AND NEW.status <> 'active'
  AND EXISTS (
    SELECT 1
    FROM circle_members own_membership
    JOIN circles circle ON circle.id = own_membership.circle_id
    WHERE own_membership.user_id = OLD.id
      AND own_membership.role IN ('owner', 'admin')
      AND circle.status = 'active'
      AND NOT EXISTS (
        SELECT 1
        FROM circle_members other_membership
        JOIN users other_user ON other_user.id = other_membership.user_id
        WHERE other_membership.circle_id = own_membership.circle_id
          AND other_membership.user_id <> OLD.id
          AND other_membership.role IN ('owner', 'admin')
          AND other_user.status = 'active'
      )
  )
BEGIN
  SELECT RAISE(ABORT, 'LAST_ADMIN_REQUIRED');
END;
