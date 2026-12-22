export const INSERT_LINK_AUDIT = `INSERT INTO link_audit (
  id, link_id, circle_id, actor_user_id, action, destination_before, destination_after,
  destination_after_exact, value_before, value_after, created_at)`;

export function enqueuePurgeSql(select: string) {
  return `INSERT INTO cache_purges (tag, requested_at) ${select}
    ON CONFLICT (tag) DO UPDATE SET requested_at = excluded.requested_at`;
}
