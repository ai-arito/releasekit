-- accountからの削除通知で消したバナーのメディアに、対象のサークル・作品を記録する。
-- 通知の再送時に、R2の削除が終わっていないメディアをサークル・作品単位で探して続きから消す。
ALTER TABLE media_deletions ADD COLUMN circle_id TEXT;
ALTER TABLE media_deletions ADD COLUMN work_id TEXT;

CREATE INDEX media_deletions_circle_idx ON media_deletions(circle_id);
CREATE INDEX media_deletions_work_idx ON media_deletions(work_id);
