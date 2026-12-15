CREATE TABLE remembered_browsers (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, token_hash)
);

CREATE INDEX remembered_browsers_expires_at_idx ON remembered_browsers(expires_at);
