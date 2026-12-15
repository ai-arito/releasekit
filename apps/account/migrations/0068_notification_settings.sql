CREATE TABLE notification_settings (
  user_id TEXT PRIMARY KEY,
  login_notice INTEGER NOT NULL DEFAULT 1 CHECK (login_notice IN (0, 1)),
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
