export const fingerprintOwnerCondition = `i.project_id = ?1 AND i.id = (
  SELECT id FROM error_issues WHERE project_id = ?1 AND fingerprint = ?2
  UNION ALL
  SELECT target_issue_id FROM issue_fingerprint_aliases WHERE project_id = ?1 AND fingerprint = ?2
  LIMIT 1
)`;
