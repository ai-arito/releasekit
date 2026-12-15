-- Spec 17: Cloudflare Workers Paid 80% ceiling optimization (banner).
-- 1. Index for listBanners (circle_id IN (...)) and circleStorageCheck (WHERE circle_id = ?).
CREATE INDEX IF NOT EXISTS banners_circle_all_idx
ON banners(circle_id, priority, created_at DESC, id DESC);

-- 2. Unified 60s-slot cache purge queue (<= 1 call/min, max 100 tags/call).
CREATE TABLE IF NOT EXISTS cache_purges (
  tag TEXT PRIMARY KEY,
  requested_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cache_purge_slot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  attempted_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO cache_purge_slot (id, attempted_at) VALUES (1, 0);

-- 3. Global R2 media storage byte accounting (3.0 GiB ceiling).
ALTER TABLE media_deletions ADD COLUMN byte_size INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS r2_media_usage (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_bytes INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO r2_media_usage (id, total_bytes)
VALUES (
  1,
  COALESCE((
    SELECT SUM(byte_size) FROM (
      SELECT DISTINCT media_key, byte_size FROM banner_variants
    )
  ), 0)
);
