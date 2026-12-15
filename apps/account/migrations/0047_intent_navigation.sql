-- 「やりたいこと」からの設定画面案内の判定記録。入力文そのものは保存しない。
-- 月間の入力トークン上限の確認、選んだ候補の再検証、通常ナビとの比較評価に使い、90日後に削除する。
CREATE TABLE intent_navigation_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  circle_id TEXT REFERENCES circles(id) ON DELETE CASCADE,
  work_id TEXT REFERENCES works(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK (outcome IN ('screen', 'none', 'undetermined', 'ai_unavailable', 'ai_rate_limited')),
  candidate_screen_ids TEXT NOT NULL CHECK (json_valid(candidate_screen_ids) AND json_type(candidate_screen_ids) = 'array'),
  suggested_screen_ids TEXT NOT NULL CHECK (json_valid(suggested_screen_ids) AND json_type(suggested_screen_ids) = 'array'),
  model TEXT,
  input_tokens INTEGER CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens INTEGER CHECK (output_tokens IS NULL OR output_tokens >= 0),
  latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
  selected_screen_id TEXT,
  selected_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK (work_id IS NULL OR circle_id IS NOT NULL),
  CHECK ((selected_screen_id IS NULL) = (selected_at IS NULL))
);

CREATE INDEX intent_navigation_requests_created_idx ON intent_navigation_requests(created_at);
CREATE INDEX intent_navigation_requests_expires_idx ON intent_navigation_requests(expires_at);
CREATE INDEX intent_navigation_requests_user_idx ON intent_navigation_requests(user_id, created_at);
