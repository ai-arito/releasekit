-- セッションは最後の利用から SESSION_TTL_DAYS 日間有効（スライディング期限）とし、
-- ログインした時点から SESSION_ABSOLUTE_TTL_DAYS 日（180日）を超えては延長しない。
-- expires_at は「今の有効期限」、absolute_expires_at は「どれだけ使っても超えない上限」。
ALTER TABLE sessions ADD COLUMN absolute_expires_at INTEGER NOT NULL DEFAULT 0;

-- 既存のセッションはログインした時点から180日を上限にする。
UPDATE sessions SET absolute_expires_at = created_at + 180 * 24 * 60 * 60 * 1000;
