-- Remove the old Clip permissions that Clip no longer authorizes anything with.
-- Rows holding them are deleted; they are not translated into the current Clip permissions.

DELETE FROM permission_group_permissions WHERE permission IN (
  'clip.bug.view', 'clip.bug.manage', 'clip.raw.ingest',
  'clip.attention.view', 'clip.attention.resolve', 'clip.project.manage'
);

DELETE FROM circle_integration_permissions WHERE permission IN (
  'clip.bug.view', 'clip.bug.manage', 'clip.raw.ingest',
  'clip.attention.view', 'clip.attention.resolve', 'clip.project.manage'
);

DELETE FROM circle_integration_user_grant_permissions WHERE permission IN (
  'clip.bug.view', 'clip.bug.manage', 'clip.raw.ingest',
  'clip.attention.view', 'clip.attention.resolve', 'clip.project.manage'
);

CREATE TABLE permission_group_permissions_next (
  group_id TEXT NOT NULL REFERENCES permission_groups(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN (
    'circle.view', 'circle.manage', 'circle.delete',
    'member.view', 'member.invite', 'member.manage', 'permission.manage',
    'work.view', 'work.create', 'work.update', 'work.delete',
    'link.view', 'link.create', 'link.update', 'link.delete',
    'banner.view', 'banner.create', 'banner.update', 'banner.delete',
    'logset.view', 'logset.create', 'logset.update', 'logset.delete',
    'clip.view', 'clip.manage', 'clip.project.settings.manage', 'clip.circle.settings.manage',
    'clip.raw.view', 'clip.connector.manage', 'clip.delivery.manage',
    'comic.view', 'comic.edit', 'comic.generate', 'comic.publish', 'comic.sales.manage',
    'billing.view', 'billing.manage', 'integration.manage'
  )),
  PRIMARY KEY (group_id, permission)
);
INSERT INTO permission_group_permissions_next (group_id, permission)
SELECT group_id, permission FROM permission_group_permissions;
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
    'clip.view', 'clip.manage', 'clip.project.settings.manage', 'clip.circle.settings.manage',
    'clip.raw.view', 'clip.connector.manage', 'clip.delivery.manage',
    'comic.view', 'comic.edit', 'comic.generate', 'comic.publish', 'comic.sales.manage',
    'billing.view', 'billing.manage', 'integration.manage'
  )),
  PRIMARY KEY (integration_id, permission)
);
INSERT INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, permission FROM circle_integration_permissions;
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
    'clip.view', 'clip.manage', 'clip.project.settings.manage', 'clip.circle.settings.manage',
    'clip.raw.view', 'clip.connector.manage', 'clip.delivery.manage',
    'comic.view', 'comic.edit', 'comic.generate', 'comic.publish', 'comic.sales.manage',
    'billing.view', 'billing.manage', 'integration.manage'
  )),
  PRIMARY KEY (grant_id, permission)
);
INSERT INTO circle_integration_user_grant_permissions_next (grant_id, permission)
SELECT grant_id, permission FROM circle_integration_user_grant_permissions;
DROP TABLE circle_integration_user_grant_permissions;
ALTER TABLE circle_integration_user_grant_permissions_next RENAME TO circle_integration_user_grant_permissions;
