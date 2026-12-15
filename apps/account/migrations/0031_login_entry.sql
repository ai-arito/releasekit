-- ログイン画面で、どのサービスから来たかを表示するための名前。
ALTER TABLE internal_sso_clients ADD COLUMN display_name TEXT;

UPDATE internal_sso_clients SET display_name = name;

-- Sanitized for OSS

-- メールで受け取るログインリンク。トークンはハッシュだけを保存し、一度使うと無効になる。
CREATE TABLE email_login_links (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  return_to TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX email_login_links_expiry_idx
ON email_login_links(expires_at, consumed_at);
