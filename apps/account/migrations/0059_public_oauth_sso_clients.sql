-- 外部サービスが Service Binding を使わず、公開HTTPの OAuth 2.0（認可コード＋PKCE＋client_secret）で account.arito にログインできるようにする。
-- client_secret_hash: client_secret の SHA-256（base64url、パディングなし）。平文は持たない。
-- NULL のクライアントは従来どおり Service Binding 専用で、POST /api/v1/sso/token は使えない。
ALTER TABLE internal_sso_clients ADD COLUMN client_secret_hash TEXT;

-- POST /api/v1/sso/token が発行し、GET /api/v1/sso/userinfo で使うアクセストークン。トークンはハッシュだけを保存する。
-- 使うたびに account のセッションとユーザーの状態を確かめるので、セッションを失効させるとトークンも使えなくなる。
-- ユーザー・セッションを消すと、トークンも一緒に消える。期限切れの行は定期実行の掃除で消す。
CREATE TABLE internal_sso_access_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES internal_sso_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX internal_sso_access_tokens_expiry_idx
ON internal_sso_access_tokens(expires_at);

-- Sanitized for OSS
