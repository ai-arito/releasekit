CREATE TABLE migration_0021_clip_affected_integrations (
  integration_id TEXT PRIMARY KEY
);

INSERT INTO migration_0021_clip_affected_integrations (integration_id)
SELECT DISTINCT integration_id
FROM circle_integration_permissions
WHERE permission IN ('clip.view', 'clip.create', 'clip.update', 'clip.delete');

INSERT OR IGNORE INTO migration_0021_clip_affected_integrations (integration_id)
SELECT DISTINCT user_grant.integration_id
FROM circle_integration_user_grant_permissions permission
JOIN circle_integration_user_grants user_grant ON user_grant.id = permission.grant_id
WHERE permission.permission IN ('clip.view', 'clip.create', 'clip.update', 'clip.delete');

-- Old Clip grants and tokens must be approved or issued again against the V3 permissions.
UPDATE circle_integration_tokens
SET revoked_at = unixepoch() * 1000
WHERE revoked_at IS NULL
  AND integration_id IN (SELECT integration_id FROM migration_0021_clip_affected_integrations);

UPDATE circle_integration_user_grants
SET revoked_at = unixepoch() * 1000
WHERE revoked_at IS NULL
  AND integration_id IN (SELECT integration_id FROM migration_0021_clip_affected_integrations);

UPDATE circle_integrations
SET updated_at = unixepoch() * 1000
WHERE id IN (SELECT integration_id FROM migration_0021_clip_affected_integrations);

CREATE TABLE permission_group_permissions_next (
  group_id TEXT NOT NULL REFERENCES permission_groups(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN (
    'circle.view', 'circle.manage', 'circle.delete',
    'member.view', 'member.invite', 'member.manage', 'permission.manage',
    'work.view', 'work.create', 'work.update', 'work.delete',
    'link.view', 'link.create', 'link.update', 'link.delete',
    'banner.view', 'banner.create', 'banner.update', 'banner.delete',
    'logset.view', 'logset.create', 'logset.update', 'logset.delete',
    'clip.bug.view', 'clip.bug.manage',
    'clip.raw.view', 'clip.raw.ingest',
    'clip.attention.view', 'clip.attention.resolve',
    'clip.connector.manage', 'clip.delivery.manage', 'clip.project.manage',
    'billing.view', 'billing.manage', 'integration.manage'
  )),
  PRIMARY KEY (group_id, permission)
);

INSERT INTO permission_group_permissions_next (group_id, permission)
SELECT group_id, permission
FROM permission_group_permissions
WHERE permission NOT IN ('clip.view', 'clip.create', 'clip.update', 'clip.delete');

-- Replace the retired coarse Clip permissions without inferring Raw access.
-- Raw viewing must be granted explicitly in account.arito after this migration.
INSERT OR IGNORE INTO permission_group_permissions_next (group_id, permission)
SELECT group_id, 'clip.bug.view'
FROM permission_group_permissions legacy
WHERE legacy.permission IN ('clip.view', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO permission_group_permissions_next (group_id, permission)
SELECT group_id, 'clip.attention.view' FROM permission_group_permissions
WHERE permission IN ('clip.view', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO permission_group_permissions_next (group_id, permission)
SELECT group_id, 'clip.raw.ingest' FROM permission_group_permissions WHERE permission = 'clip.create';
INSERT OR IGNORE INTO permission_group_permissions_next (group_id, permission)
SELECT group_id, 'clip.bug.manage' FROM permission_group_permissions WHERE permission IN ('clip.update', 'clip.delete');
INSERT OR IGNORE INTO permission_group_permissions_next (group_id, permission)
SELECT group_id, 'clip.attention.resolve' FROM permission_group_permissions WHERE permission IN ('clip.update', 'clip.delete');
INSERT OR IGNORE INTO permission_group_permissions_next (group_id, permission)
SELECT group_id, 'clip.connector.manage' FROM permission_group_permissions WHERE permission IN ('clip.create', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO permission_group_permissions_next (group_id, permission)
SELECT group_id, 'clip.delivery.manage' FROM permission_group_permissions WHERE permission IN ('clip.create', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO permission_group_permissions_next (group_id, permission)
SELECT group_id, 'clip.project.manage' FROM permission_group_permissions WHERE permission IN ('clip.update', 'clip.delete');

DROP TABLE permission_group_permissions;
ALTER TABLE permission_group_permissions_next RENAME TO permission_group_permissions;

CREATE TABLE circle_integration_permissions_next (
  integration_id TEXT NOT NULL REFERENCES circle_integrations(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN (
    'circle.view', 'circle.manage', 'circle.delete',
    'member.view', 'member.invite', 'member.manage', 'permission.manage',
    'work.view', 'work.create', 'work.update', 'work.delete',
    'link.view', 'link.create', 'link.update', 'link.delete',
    'banner.view', 'banner.create', 'banner.update', 'banner.delete',
    'logset.view', 'logset.create', 'logset.update', 'logset.delete',
    'clip.bug.view', 'clip.bug.manage',
    'clip.raw.view', 'clip.raw.ingest',
    'clip.attention.view', 'clip.attention.resolve',
    'clip.connector.manage', 'clip.delivery.manage', 'clip.project.manage',
    'billing.view', 'billing.manage', 'integration.manage'
  )),
  PRIMARY KEY (integration_id, permission)
);

INSERT INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, permission
FROM circle_integration_permissions
WHERE permission NOT IN ('clip.view', 'clip.create', 'clip.update', 'clip.delete');

INSERT OR IGNORE INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, 'clip.bug.view'
FROM circle_integration_permissions legacy
WHERE legacy.permission IN ('clip.view', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, 'clip.attention.view' FROM circle_integration_permissions
WHERE permission IN ('clip.view', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, 'clip.raw.ingest' FROM circle_integration_permissions WHERE permission = 'clip.create';
INSERT OR IGNORE INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, 'clip.bug.manage' FROM circle_integration_permissions WHERE permission IN ('clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, 'clip.attention.resolve' FROM circle_integration_permissions WHERE permission IN ('clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, 'clip.connector.manage' FROM circle_integration_permissions WHERE permission IN ('clip.create', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, 'clip.delivery.manage' FROM circle_integration_permissions WHERE permission IN ('clip.create', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, 'clip.project.manage' FROM circle_integration_permissions WHERE permission IN ('clip.update', 'clip.delete');

DROP TABLE circle_integration_permissions;
ALTER TABLE circle_integration_permissions_next RENAME TO circle_integration_permissions;

CREATE TABLE circle_integration_user_grant_permissions_next (
  grant_id TEXT NOT NULL REFERENCES circle_integration_user_grants(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN (
    'circle.view', 'circle.manage', 'circle.delete',
    'member.view', 'member.invite', 'member.manage', 'permission.manage',
    'work.view', 'work.create', 'work.update', 'work.delete',
    'link.view', 'link.create', 'link.update', 'link.delete',
    'banner.view', 'banner.create', 'banner.update', 'banner.delete',
    'logset.view', 'logset.create', 'logset.update', 'logset.delete',
    'clip.bug.view', 'clip.bug.manage',
    'clip.raw.view', 'clip.raw.ingest',
    'clip.attention.view', 'clip.attention.resolve',
    'clip.connector.manage', 'clip.delivery.manage', 'clip.project.manage',
    'billing.view', 'billing.manage', 'integration.manage'
  )),
  PRIMARY KEY (grant_id, permission)
);

INSERT INTO circle_integration_user_grant_permissions_next (grant_id, permission)
SELECT grant_id, permission
FROM circle_integration_user_grant_permissions
WHERE permission NOT IN ('clip.view', 'clip.create', 'clip.update', 'clip.delete');

INSERT OR IGNORE INTO circle_integration_user_grant_permissions_next (grant_id, permission)
SELECT grant_id, 'clip.bug.view' FROM circle_integration_user_grant_permissions
WHERE permission IN ('clip.view', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_user_grant_permissions_next (grant_id, permission)
SELECT grant_id, 'clip.attention.view' FROM circle_integration_user_grant_permissions
WHERE permission IN ('clip.view', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_user_grant_permissions_next (grant_id, permission)
SELECT grant_id, 'clip.raw.ingest' FROM circle_integration_user_grant_permissions WHERE permission = 'clip.create';
INSERT OR IGNORE INTO circle_integration_user_grant_permissions_next (grant_id, permission)
SELECT grant_id, 'clip.bug.manage' FROM circle_integration_user_grant_permissions WHERE permission IN ('clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_user_grant_permissions_next (grant_id, permission)
SELECT grant_id, 'clip.attention.resolve' FROM circle_integration_user_grant_permissions WHERE permission IN ('clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_user_grant_permissions_next (grant_id, permission)
SELECT grant_id, 'clip.connector.manage' FROM circle_integration_user_grant_permissions WHERE permission IN ('clip.create', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_user_grant_permissions_next (grant_id, permission)
SELECT grant_id, 'clip.delivery.manage' FROM circle_integration_user_grant_permissions WHERE permission IN ('clip.create', 'clip.update', 'clip.delete');
INSERT OR IGNORE INTO circle_integration_user_grant_permissions_next (grant_id, permission)
SELECT grant_id, 'clip.project.manage' FROM circle_integration_user_grant_permissions WHERE permission IN ('clip.update', 'clip.delete');

DROP TABLE circle_integration_user_grant_permissions;
ALTER TABLE circle_integration_user_grant_permissions_next
RENAME TO circle_integration_user_grant_permissions;

DELETE FROM internal_sso_codes WHERE client_id = 'clip';

-- Sanitized for OSS

DROP TABLE migration_0021_clip_affected_integrations;
