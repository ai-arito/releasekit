-- サークルの契約プランを free・indie・studio の3つにする（shared/circle-plans.ts）。
-- これまでの 'included' は全サークル共通の仮の値だった。既存のサークルは今の使い方を変えないよう studio にし、
-- 新しく作るサークルは free で始める。

UPDATE circle_entitlements
SET plan_key = 'studio',
    updated_at = unixepoch() * 1000
WHERE plan_key = 'included';

CREATE TRIGGER circle_entitlements_plan_key_insert
BEFORE INSERT ON circle_entitlements
WHEN NEW.plan_key NOT IN ('free', 'indie', 'studio')
BEGIN
  SELECT RAISE(ABORT, 'CIRCLE_PLAN_UNKNOWN');
END;

CREATE TRIGGER circle_entitlements_plan_key_update
BEFORE UPDATE OF plan_key ON circle_entitlements
WHEN NEW.plan_key NOT IN ('free', 'indie', 'studio')
BEGIN
  SELECT RAISE(ABORT, 'CIRCLE_PLAN_UNKNOWN');
END;
