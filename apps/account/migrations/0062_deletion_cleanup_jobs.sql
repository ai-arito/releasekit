-- 期限満了した本体の物理削除と、R2/OAuth清掃の引継ぎを同一トランザクションで確定する。
-- 本体への外部キーは持たず、清掃成功まで保持する。メールやOAuthトークンは保存しない。
CREATE TABLE deletion_cleanup_jobs (
  subject_type TEXT NOT NULL CHECK (subject_type IN ('circle', 'user')),
  subject_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (subject_type, subject_id)
) WITHOUT ROWID;

CREATE INDEX deletion_cleanup_jobs_pending_idx
ON deletion_cleanup_jobs(next_attempt_at, created_at);

-- 作品数に応じて行を分け、大きなJSONやR2の一括削除上限に依存しない。
CREATE TABLE deletion_cleanup_media (
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  media_key TEXT NOT NULL CHECK (media_key <> ''),
  PRIMARY KEY (subject_type, subject_id, media_key),
  FOREIGN KEY (subject_type, subject_id)
    REFERENCES deletion_cleanup_jobs(subject_type, subject_id) ON DELETE CASCADE
) WITHOUT ROWID;
