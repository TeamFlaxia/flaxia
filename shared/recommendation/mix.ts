// For You source policy. Kept in `shared/` so the Hono recommendation route and
// the Svelte client ranker apply exactly the same rule.

/**
 * Federated content is no longer displayed anywhere: For You is local-only.
 * The recommendation queries supply local posts, so this simply preserves
 * order and caps the result at `limit`.
 */
export function presentForYou<T>(posts: readonly T[], limit: number): T[] {
  if (limit <= 0) return [];
  return posts.slice(0, limit);
}
