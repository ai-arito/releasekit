-- Wave 3 (P2-11): issue_facets aggregation table, search lookup indexes, and debug symbol rotation index

CREATE TABLE IF NOT EXISTS issue_facets (
  issue_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  facet_type TEXT NOT NULL CHECK (facet_type IN ('os', 'version', 'gpu')),
  facet_value TEXT NOT NULL,
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (issue_id, facet_type, facet_value),
  FOREIGN KEY (issue_id) REFERENCES error_issues(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_issue_facets_project_lookup
  ON issue_facets (project_id, facet_type, facet_value, issue_id);

CREATE INDEX IF NOT EXISTS idx_issue_facets_issue_rank
  ON issue_facets (issue_id, facet_type, occurrence_count DESC, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_debug_files_project_rotation
  ON debug_files (project_id, release, uploaded_at ASC);

CREATE INDEX IF NOT EXISTS idx_error_issues_open_stale_cleanup
  ON error_issues (status, last_seen_at ASC);

INSERT OR IGNORE INTO issue_facets (
  issue_id,
  project_id,
  facet_type,
  facet_value,
  occurrence_count,
  last_seen_at
)
SELECT
  e.issue_id,
  e.project_id,
  'os',
  SUBSTR(
    TRIM(
      COALESCE(
        NULLIF(TRIM(e.os_name || CASE WHEN e.os_version <> '' THEN ' ' || e.os_version ELSE '' END), ''),
        NULLIF(TRIM(e.platform), '')
      )
    ),
    1,
    128
  ) AS facet_value,
  SUM(e.occurrences),
  MAX(e.occurred_at)
FROM error_events e
WHERE COALESCE(
    NULLIF(TRIM(e.os_name || CASE WHEN e.os_version <> '' THEN ' ' || e.os_version ELSE '' END), ''),
    NULLIF(TRIM(e.platform), ''),
    ''
  ) <> ''
  AND LOWER(
    COALESCE(
      NULLIF(TRIM(e.os_name || CASE WHEN e.os_version <> '' THEN ' ' || e.os_version ELSE '' END), ''),
      NULLIF(TRIM(e.platform), '')
    )
  ) <> 'unknown'
  AND EXISTS (SELECT 1 FROM error_issues i WHERE i.id = e.issue_id)
GROUP BY e.issue_id, e.project_id, facet_value;

INSERT OR IGNORE INTO issue_facets (
  issue_id,
  project_id,
  facet_type,
  facet_value,
  occurrence_count,
  last_seen_at
)
SELECT
  e.issue_id,
  e.project_id,
  'version',
  SUBSTR(TRIM(e.game_version), 1, 128) AS facet_value,
  SUM(e.occurrences),
  MAX(e.occurred_at)
FROM error_events e
WHERE TRIM(e.game_version) <> ''
  AND EXISTS (SELECT 1 FROM error_issues i WHERE i.id = e.issue_id)
GROUP BY e.issue_id, e.project_id, facet_value;

INSERT OR IGNORE INTO issue_facets (
  issue_id,
  project_id,
  facet_type,
  facet_value,
  occurrence_count,
  last_seen_at
)
SELECT
  e.issue_id,
  e.project_id,
  'gpu',
  SUBSTR(TRIM(e.gpu_name), 1, 128) AS facet_value,
  SUM(e.occurrences),
  MAX(e.occurred_at)
FROM error_events e
WHERE TRIM(e.gpu_name) <> ''
  AND EXISTS (SELECT 1 FROM error_issues i WHERE i.id = e.issue_id)
GROUP BY e.issue_id, e.project_id, facet_value;
