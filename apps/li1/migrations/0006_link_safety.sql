-- Query forwarding is opt-in per link and only ever adds keys the destination does not already have.
ALTER TABLE links
ADD COLUMN forward_query INTEGER NOT NULL DEFAULT 0 CHECK (forward_query IN (0, 1));

-- Circles account has scheduled for deletion. Their links stop redirecting until account deletes the circle.
CREATE TABLE suspended_circles (
  circle_id TEXT PRIMARY KEY,
  suspended_at INTEGER NOT NULL
);

-- Destination changes keep the origin and path before/after (query and fragment may carry secrets).
ALTER TABLE link_audit ADD COLUMN destination_before TEXT;
ALTER TABLE link_audit ADD COLUMN destination_after TEXT;

-- Monthly input-token budget for the optional Clef search assist.
CREATE TABLE ai_search_usage (
  month TEXT PRIMARY KEY,
  input_tokens INTEGER NOT NULL
);
