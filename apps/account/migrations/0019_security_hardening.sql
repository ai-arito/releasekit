ALTER TABLE auth_challenges
ADD COLUMN session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE;

DELETE FROM auth_challenges WHERE flow = 'passkey_add';

CREATE TABLE sensitive_action_challenges_next (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN (
    'email_change', 'account_delete', 'passkey_add', 'passkey_delete',
    'identity_link', 'identity_unlink'
  )),
  challenge TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

INSERT INTO sensitive_action_challenges_next
SELECT * FROM sensitive_action_challenges;

DROP TABLE sensitive_action_challenges;
ALTER TABLE sensitive_action_challenges_next RENAME TO sensitive_action_challenges;
CREATE INDEX sensitive_action_challenges_expiry_idx
ON sensitive_action_challenges(expires_at);

CREATE TABLE sensitive_action_authorizations_next (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN (
    'email_change', 'account_delete', 'passkey_add', 'passkey_delete',
    'identity_link', 'identity_unlink'
  )),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

INSERT INTO sensitive_action_authorizations_next
SELECT * FROM sensitive_action_authorizations;

DROP TABLE sensitive_action_authorizations;
ALTER TABLE sensitive_action_authorizations_next RENAME TO sensitive_action_authorizations;
CREATE INDEX sensitive_action_authorizations_expiry_idx
ON sensitive_action_authorizations(expires_at, consumed_at);

ALTER TABLE circle_integration_user_grants
ADD COLUMN member_only INTEGER NOT NULL DEFAULT 0 CHECK (member_only IN (0, 1));

ALTER TABLE circle_integration_user_grants
ADD COLUMN all_works INTEGER NOT NULL DEFAULT 1 CHECK (all_works IN (0, 1));

CREATE TABLE circle_integration_user_grant_permissions (
  grant_id TEXT NOT NULL REFERENCES circle_integration_user_grants(id) ON DELETE CASCADE,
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
  PRIMARY KEY (grant_id, permission)
);

CREATE TABLE circle_integration_user_grant_works (
  grant_id TEXT NOT NULL REFERENCES circle_integration_user_grants(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  PRIMARY KEY (grant_id, work_id)
);

UPDATE circle_integration_user_grants
SET member_only = COALESCE((
  SELECT integration.member_only
  FROM circle_integrations integration
  WHERE integration.id = circle_integration_user_grants.integration_id
), 0),
all_works = CASE WHEN EXISTS (
  SELECT 1
  FROM circle_integration_works scope
  WHERE scope.integration_id = circle_integration_user_grants.integration_id
) THEN 0 ELSE 1 END;

INSERT INTO circle_integration_user_grant_permissions (grant_id, permission)
SELECT user_grant.id, permission.permission
FROM circle_integration_user_grants user_grant
JOIN circle_integration_permissions permission
  ON permission.integration_id = user_grant.integration_id;

INSERT INTO circle_integration_user_grant_works (grant_id, work_id)
SELECT user_grant.id, scope.work_id
FROM circle_integration_user_grants user_grant
JOIN circle_integration_works scope
  ON scope.integration_id = user_grant.integration_id;
