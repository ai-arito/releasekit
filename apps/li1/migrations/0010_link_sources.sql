ALTER TABLE links ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'
  CHECK (source IN ('manual', 'banner', 'logset'));

CREATE INDEX links_circle_source_created ON links(circle_id, source, created_at DESC, id DESC);
CREATE INDEX links_work_source ON links(circle_id, work_id, source);

-- 発行記録はリンク削除後も残し、同じ発行IDによる無断の再発行を防ぐ。
CREATE TABLE link_issuances (
  source TEXT NOT NULL CHECK (source IN ('banner', 'logset')),
  issuance_id TEXT NOT NULL,
  link_id TEXT NOT NULL,
  circle_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (source, issuance_id)
);

-- dry-runで照合した内容を適用時に再確認する。コードの推測からは登録しない。
CREATE TABLE link_source_backfills (
  migration_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('banner', 'logset')),
  evidence_id TEXT NOT NULL,
  code TEXT NOT NULL,
  circle_id TEXT NOT NULL,
  work_id TEXT,
  before_source TEXT NOT NULL,
  before_work_id TEXT,
  applied_at INTEGER,
  PRIMARY KEY (migration_id, source, evidence_id)
);
CREATE INDEX link_source_backfills_evidence ON link_source_backfills(source, evidence_id);
