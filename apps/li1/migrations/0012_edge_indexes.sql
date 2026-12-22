CREATE INDEX links_circle_updated ON links(circle_id, updated_at DESC, id DESC);
CREATE INDEX link_issuances_circle ON link_issuances(circle_id);
CREATE INDEX link_source_backfills_circle ON link_source_backfills(circle_id);
CREATE INDEX cache_purges_requested ON cache_purges(requested_at);
