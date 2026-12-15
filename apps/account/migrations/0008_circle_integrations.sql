CREATE TABLE circle_entitlements (
  circle_id TEXT PRIMARY KEY REFERENCES circles(id) ON DELETE CASCADE,
  plan_key TEXT NOT NULL DEFAULT 'included',
  seat_limit INTEGER CHECK (seat_limit IS NULL OR seat_limit > 0),
  external_integrations_enabled INTEGER NOT NULL DEFAULT 1
    CHECK (external_integrations_enabled IN (0, 1)),
  external_integration_limit INTEGER
    CHECK (external_integration_limit IS NULL OR external_integration_limit >= 0),
  monthly_integration_request_limit INTEGER
    CHECK (monthly_integration_request_limit IS NULL OR monthly_integration_request_limit >= 0),
  updated_at INTEGER NOT NULL
);

INSERT INTO circle_entitlements (circle_id, updated_at)
SELECT id, updated_at FROM circles;

CREATE TABLE circle_integrations (
  id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK (mode IN ('user_authorized', 'service_account')),
  member_only INTEGER NOT NULL DEFAULT 0 CHECK (member_only IN (0, 1)),
  client_id TEXT NOT NULL UNIQUE,
  redirect_uris_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  disabled_at INTEGER,
  UNIQUE (id, circle_id)
);

CREATE INDEX circle_integrations_circle_status_idx
ON circle_integrations(circle_id, status, created_at DESC);

CREATE TABLE circle_integration_permissions (
  integration_id TEXT NOT NULL REFERENCES circle_integrations(id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN (
    'circle.view', 'circle.manage', 'circle.delete',
    'member.view', 'member.invite', 'member.manage', 'permission.manage',
    'work.view', 'work.create', 'work.update', 'work.delete',
    'billing.view', 'billing.manage', 'integration.manage'
  )),
  PRIMARY KEY (integration_id, permission)
);

CREATE UNIQUE INDEX works_id_circle_unique ON works(id, circle_id);

CREATE TABLE circle_integration_works (
  integration_id TEXT NOT NULL,
  circle_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  PRIMARY KEY (integration_id, work_id),
  FOREIGN KEY (integration_id, circle_id)
    REFERENCES circle_integrations(id, circle_id) ON DELETE CASCADE,
  FOREIGN KEY (work_id, circle_id)
    REFERENCES works(id, circle_id) ON DELETE CASCADE
);

CREATE TABLE circle_integration_credentials (
  integration_id TEXT PRIMARY KEY REFERENCES circle_integrations(id) ON DELETE CASCADE,
  secret_hash TEXT NOT NULL UNIQUE,
  secret_hint TEXT NOT NULL,
  rotated_at INTEGER NOT NULL
);

CREATE TABLE circle_integration_user_grants (
  id TEXT PRIMARY KEY,
  integration_id TEXT NOT NULL REFERENCES circle_integrations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE UNIQUE INDEX circle_integration_active_user_grant_unique
ON circle_integration_user_grants(integration_id, user_id)
WHERE revoked_at IS NULL;

CREATE TABLE circle_integration_authorization_codes (
  code_hash TEXT PRIMARY KEY,
  integration_id TEXT NOT NULL REFERENCES circle_integrations(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES circle_integration_user_grants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE INDEX circle_integration_authorization_codes_expiry_idx
ON circle_integration_authorization_codes(expires_at, used_at);

CREATE TABLE circle_integration_tokens (
  token_hash TEXT PRIMARY KEY,
  integration_id TEXT NOT NULL REFERENCES circle_integrations(id) ON DELETE CASCADE,
  grant_id TEXT REFERENCES circle_integration_user_grants(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX circle_integration_tokens_expiry_idx
ON circle_integration_tokens(expires_at, revoked_at);

CREATE TABLE circle_integration_usage (
  integration_id TEXT NOT NULL REFERENCES circle_integrations(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  PRIMARY KEY (integration_id, period)
);
