CREATE INDEX IF NOT EXISTS changelog_outputs_circle_updated_idx
ON changelog_outputs(circle_id, updated_at DESC, id DESC);
