/**
 * SQL predicate that limits rows of `posts p` to what a local viewer may see.
 *
 * Shared by the post read paths and the scheduled publisher so delayed mention
 * and quote notifications apply the same readability rule as `GET /api/posts/:id`.
 */
export function visibilityFilter(currentUserId: string | null | undefined): {
  sql: string;
  params: string[];
} {
  if (!currentUserId) {
    return {
      sql: `AND COALESCE(p.visibility, 'public') IN ('public', 'unlisted')`,
      params: [],
    };
  }
  return {
    sql: `AND (
      COALESCE(p.visibility, 'public') IN ('public', 'unlisted')
      OR (COALESCE(p.visibility, 'public') = 'private' AND (
        p.user_id = ? OR p.visibility_root_author_id = ? OR EXISTS (
          SELECT 1 FROM follows
          WHERE follower_id = ? AND followee_id = COALESCE(p.visibility_root_author_id, p.user_id)
        )
      ))
      OR (COALESCE(p.visibility, 'public') = 'direct' AND (
        p.user_id = ? OR (
          json_valid(p.mentions) AND EXISTS (
            SELECT 1 FROM json_each(p.mentions) WHERE json_extract(value, '$.user_id') = ?
          )
        )
      ))
    )`,
    params: [currentUserId, currentUserId, currentUserId, currentUserId, currentUserId],
  };
}
