CREATE TABLE circle_integration_permissions_next (
  integration_id TEXT NOT NULL REFERENCES circle_integrations(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN (
    'circle.view', 'circle.manage', 'circle.delete',
    'member.view', 'member.invite', 'member.manage', 'permission.manage',
    'work.view', 'work.create', 'work.update', 'work.delete',
    'link.view', 'link.create', 'link.update', 'link.delete',
    'banner.view', 'banner.create', 'banner.update', 'banner.delete',
    'logset.view', 'logset.create', 'logset.update', 'logset.delete',
    'clip.view', 'clip.create', 'clip.update', 'clip.delete',
    'billing.view', 'billing.manage', 'integration.manage'
  )),
  PRIMARY KEY (integration_id, permission)
);

INSERT INTO circle_integration_permissions_next (integration_id, permission)
SELECT integration_id, permission FROM circle_integration_permissions;

DROP TABLE circle_integration_permissions;
ALTER TABLE circle_integration_permissions_next RENAME TO circle_integration_permissions;
