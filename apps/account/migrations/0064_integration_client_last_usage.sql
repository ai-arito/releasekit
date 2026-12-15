-- 最終利用は本人・許可元・クライアント単位。既存の許可日時には触れない。
CREATE TABLE integration_client_last_usage (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('remote_mcp', 'circle_integration')),
  client_id TEXT NOT NULL,
  last_used_at INTEGER NOT NULL CHECK (last_used_at > 0),
  PRIMARY KEY (user_id, source, client_id)
);
