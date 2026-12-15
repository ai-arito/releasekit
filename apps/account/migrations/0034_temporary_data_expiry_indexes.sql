-- Cronで期限切れの一時データを消すときに使う索引。
CREATE INDEX signup_requests_expiry_idx ON signup_requests(expires_at);
CREATE INDEX oauth_flows_expiry_idx ON oauth_flows(expires_at);
CREATE INDEX auth_challenges_expiry_idx ON auth_challenges(expires_at);
CREATE INDEX sessions_expiry_idx ON sessions(expires_at);
CREATE INDEX sessions_revoked_idx ON sessions(revoked_at) WHERE revoked_at IS NOT NULL;
