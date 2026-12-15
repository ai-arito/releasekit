DROP TRIGGER IF EXISTS passkeys_keep_authenticator;

CREATE TRIGGER passkeys_keep_authenticator
BEFORE DELETE ON passkeys
WHEN (SELECT COUNT(*) FROM passkeys WHERE user_id = OLD.user_id) <= 1
  AND EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id AND status = 'active')
BEGIN
  SELECT RAISE(ABORT, 'LAST_PASSKEY');
END;

DROP TRIGGER IF EXISTS external_identities_require_passkey;

CREATE TRIGGER external_identities_require_passkey
BEFORE DELETE ON external_identities
WHEN (SELECT COUNT(*) FROM passkeys WHERE user_id = OLD.user_id) = 0
  AND EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id AND status = 'active')
BEGIN
  SELECT RAISE(ABORT, 'PASSKEY_REQUIRED');
END;

DROP TRIGGER IF EXISTS circle_members_keep_admin_on_delete;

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
