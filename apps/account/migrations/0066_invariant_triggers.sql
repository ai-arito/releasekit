-- 制約トリガーはmigrationsで管理する。既存の定義はIF NOT EXISTSで維持する。

CREATE TRIGGER IF NOT EXISTS circle_members_enforce_seat_limit
BEFORE INSERT ON circle_members
WHEN EXISTS (
  SELECT 1
  FROM circle_entitlements entitlement
  WHERE entitlement.circle_id = NEW.circle_id
    AND entitlement.seat_limit IS NOT NULL
    AND (
      SELECT COUNT(*)
      FROM circle_members member
      JOIN users user ON user.id = member.user_id
      WHERE member.circle_id = NEW.circle_id
        AND user.status = 'active'
    ) >= entitlement.seat_limit
)
BEGIN
  SELECT RAISE(ABORT, 'SEAT_LIMIT_REACHED');
END;

CREATE TRIGGER IF NOT EXISTS circle_integrations_require_enabled_plan
BEFORE INSERT ON circle_integrations
WHEN NEW.status = 'active'
  AND COALESCE((
    SELECT entitlement.external_integrations_enabled
    FROM circle_entitlements entitlement
    WHERE entitlement.circle_id = NEW.circle_id
  ), 0) = 0
BEGIN
  SELECT RAISE(ABORT, 'INTEGRATION_PLAN_UNAVAILABLE');
END;

CREATE TRIGGER IF NOT EXISTS circle_integrations_enforce_plan_limit
BEFORE INSERT ON circle_integrations
WHEN NEW.status = 'active'
  AND (
    SELECT entitlement.external_integration_limit
    FROM circle_entitlements entitlement
    WHERE entitlement.circle_id = NEW.circle_id
  ) IS NOT NULL
  AND (
    SELECT COUNT(*)
    FROM circle_integrations integration
    WHERE integration.circle_id = NEW.circle_id
      AND integration.status = 'active'
  ) >= (
    SELECT entitlement.external_integration_limit
    FROM circle_entitlements entitlement
    WHERE entitlement.circle_id = NEW.circle_id
  )
BEGIN
  SELECT RAISE(ABORT, 'INTEGRATION_LIMIT_REACHED');
END;

CREATE TRIGGER IF NOT EXISTS circle_integrations_require_enabled_plan_on_reactivation
BEFORE UPDATE OF status ON circle_integrations
WHEN OLD.status = 'disabled'
  AND NEW.status = 'active'
  AND COALESCE((
    SELECT entitlement.external_integrations_enabled
    FROM circle_entitlements entitlement
    WHERE entitlement.circle_id = NEW.circle_id
  ), 0) = 0
BEGIN
  SELECT RAISE(ABORT, 'INTEGRATION_PLAN_UNAVAILABLE');
END;

CREATE TRIGGER IF NOT EXISTS circle_integrations_enforce_plan_limit_on_reactivation
BEFORE UPDATE OF status ON circle_integrations
WHEN OLD.status = 'disabled'
  AND NEW.status = 'active'
  AND (
    SELECT entitlement.external_integration_limit
    FROM circle_entitlements entitlement
    WHERE entitlement.circle_id = NEW.circle_id
  ) IS NOT NULL
  AND (
    SELECT COUNT(*)
    FROM circle_integrations integration
    WHERE integration.circle_id = NEW.circle_id
      AND integration.status = 'active'
  ) >= (
    SELECT entitlement.external_integration_limit
    FROM circle_entitlements entitlement
    WHERE entitlement.circle_id = NEW.circle_id
  )
BEGIN
  SELECT RAISE(ABORT, 'INTEGRATION_LIMIT_REACHED');
END;

CREATE TRIGGER IF NOT EXISTS circle_members_keep_admin_on_role_change
BEFORE UPDATE OF role ON circle_members
WHEN OLD.role IN ('owner', 'admin')
  AND NEW.role = 'member'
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

-- セッションの有効期限は、ログイン時に決めた絶対上限（absolute_expires_at）を超えない。
CREATE TRIGGER IF NOT EXISTS sessions_expiry_within_absolute_limit_insert
BEFORE INSERT ON sessions
WHEN NEW.absolute_expires_at <= NEW.created_at OR NEW.expires_at > NEW.absolute_expires_at
BEGIN
  SELECT RAISE(ABORT, 'SESSION_ABSOLUTE_EXPIRY_EXCEEDED');
END;

CREATE TRIGGER IF NOT EXISTS sessions_expiry_within_absolute_limit_update
BEFORE UPDATE OF expires_at, absolute_expires_at ON sessions
WHEN NEW.expires_at > NEW.absolute_expires_at OR NEW.absolute_expires_at <> OLD.absolute_expires_at
BEGIN
  SELECT RAISE(ABORT, 'SESSION_ABSOLUTE_EXPIRY_EXCEEDED');
END;
