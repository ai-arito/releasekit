ALTER TABLE users ADD COLUMN default_home_service TEXT NOT NULL DEFAULT 'account'
  CHECK (default_home_service IN ('account', 'li1', 'banner', 'logset', 'clip'));
