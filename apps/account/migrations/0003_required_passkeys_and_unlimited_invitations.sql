DROP TRIGGER IF EXISTS invitation_redemptions_available;
DROP TRIGGER IF EXISTS invitation_redemptions_increment;
DROP TRIGGER IF EXISTS passkeys_keep_authenticator;
DROP TRIGGER IF EXISTS external_identities_keep_authenticator;
DROP TRIGGER IF EXISTS external_identities_require_passkey;

CREATE TABLE invitations_replacement (
  id TEXT PRIMARY KEY,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  target_email TEXT COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  permission_group_id TEXT REFERENCES permission_groups(id) ON DELETE SET NULL,
  max_uses INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
  use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  expires_at INTEGER,
  revoked_at INTEGER,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL
);

INSERT INTO invitations_replacement
  (id, circle_id, token_hash, target_email, role, permission_group_id, max_uses,
   use_count, expires_at, revoked_at, created_by, created_at)
SELECT id, circle_id, token_hash, target_email, role, permission_group_id, max_uses,
       use_count, expires_at, revoked_at, created_by, created_at
FROM invitations;

CREATE TABLE invitation_redemptions_backup AS
SELECT invitation_id, user_id, redeemed_at FROM invitation_redemptions;

DROP TABLE invitation_redemptions;
DROP TABLE invitations;
ALTER TABLE invitations_replacement RENAME TO invitations;

CREATE INDEX invitations_circle_active_idx ON invitations(circle_id, revoked_at, expires_at);

CREATE TABLE invitation_redemptions (
  invitation_id TEXT NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redeemed_at INTEGER NOT NULL,
  PRIMARY KEY (invitation_id, user_id)
);

INSERT INTO invitation_redemptions (invitation_id, user_id, redeemed_at)
SELECT invitation_id, user_id, redeemed_at FROM invitation_redemptions_backup;
DROP TABLE invitation_redemptions_backup;
