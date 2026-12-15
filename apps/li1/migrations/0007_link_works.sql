-- Optional work a link is filed under. Links stay owned by the circle; account's work.deleted notice clears it.
ALTER TABLE links ADD COLUMN work_id TEXT;

CREATE INDEX links_circle_work_created_idx
ON links(circle_id, work_id, created_at DESC);
