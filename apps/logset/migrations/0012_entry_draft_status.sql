ALTER TABLE changelog_entries ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published'));

CREATE INDEX changelog_entries_output_status_published_idx
ON changelog_entries(output_id, status, published_at DESC, created_at DESC, id DESC);
