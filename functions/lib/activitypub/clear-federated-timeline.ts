/**
 * Admin "clear federated timeline" (連合タイムラインをクリア).
 *
 * Removes only the rows the popularity pool created: posts carrying an
 * `ap_pool_metrics` marker, their metrics/language/attachment rows, and the
 * discovery locks/cooldowns that could block an immediate forced scan.
 * Inbox-delivered Notes from followed actors and all local content survive.
 * The next scan rebuilds the ranked feed from scratch.
 */
import type { ClearFederationResponse } from '../../../shared/types/admin-federation.ts';
import type { Db } from '../ports/index.ts';

/** One call never deletes more than this many pool posts; repeat to drain. */
export const CLEAR_POST_LIMIT = 500;

type Changes = { meta?: { changes?: number } };

function changes(results: unknown[], index: number): number {
  return (results[index] as Changes | undefined)?.meta?.changes ?? 0;
}

async function countRemaining(db: Db): Promise<{ kept: number; pool: number }> {
  const [kept, pool] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM posts
         WHERE actor_id IS NOT NULL AND status = 'published' AND hidden = 0
           AND NOT EXISTS (SELECT 1 FROM ap_pool_metrics m WHERE m.post_id = posts.id)`,
      )
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM posts p
         WHERE p.user_id = '' AND p.actor_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM ap_pool_metrics m WHERE m.post_id = p.id)`,
      )
      .first<{ n: number }>(),
  ]);
  return { kept: kept?.n ?? 0, pool: pool?.n ?? 0 };
}

/**
 * Delete at most `limit` pool-origin posts. D1 batches are atomic, so a
 * foreign-key failure rolls back the whole clear instead of leaving orphaned
 * metrics behind. Self-references in `posts` have no ON DELETE action: local
 * replies and quotes must be detached before the post rows go away (the same
 * rule as the hourly pool prune).
 */
export async function clearFederatedTimeline(db: Db, limit = CLEAR_POST_LIMIT): Promise<ClearFederationResponse> {
  const bounded = Number.isFinite(limit)
    ? Math.max(0, Math.min(Math.floor(limit), CLEAR_POST_LIMIT))
    : CLEAR_POST_LIMIT;
  const candidates = await db
    .prepare(
      `SELECT p.id FROM posts p
       WHERE p.user_id = '' AND p.actor_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM ap_pool_metrics m WHERE m.post_id = p.id)
       ORDER BY p.id ASC
       LIMIT ?`,
    )
    .bind(bounded)
    .all<{ id: string }>();
  const ids = (candidates.results ?? []).map((row) => row.id);
  const idList = JSON.stringify(ids);

  // Metrics/language rows whose post vanished in an earlier partial cleanup
  // are removed on every call, including the idempotent no-op call.
  const orphanMetrics = db.prepare('DELETE FROM ap_pool_metrics WHERE post_id NOT IN (SELECT id FROM posts)');
  const orphanLanguage = db.prepare('DELETE FROM ap_pool_language WHERE post_id NOT IN (SELECT id FROM posts)');
  // The table is tiny and only holds short-lived discovery locks/cooldowns.
  // Resetting all keys guarantees a forced scan is not blocked by a stale
  // owner; operators must not run clear while a scan is actually in flight.
  const resetLocks = db.prepare('DELETE FROM ap_discovery_locks');

  let results: unknown[];
  if (ids.length === 0) {
    results = await db.batch([orphanMetrics, orphanLanguage, resetLocks]);
  } else {
    results = await db.batch([
      orphanMetrics,
      orphanLanguage,
      // A local reply may point at a pool post via root_id even when its
      // parent survives, and a local post may quote a pool post. Detach both
      // or the DELETE below trips a foreign key and rolls the batch back.
      db
        .prepare(
          `UPDATE posts SET parent_id = NULL, root_id = NULL
           WHERE parent_id IN (SELECT value FROM json_each(?)) OR root_id IN (SELECT value FROM json_each(?))`,
        )
        .bind(idList, idList),
      db
        .prepare('UPDATE posts SET quoted_post_id = NULL WHERE quoted_post_id IN (SELECT value FROM json_each(?))')
        .bind(idList),
      db.prepare('DELETE FROM ap_pool_metrics WHERE post_id IN (SELECT value FROM json_each(?))').bind(idList),
      db.prepare('DELETE FROM ap_pool_language WHERE post_id IN (SELECT value FROM json_each(?))').bind(idList),
      // Cascades would remove these too; deleting explicitly gives real counts.
      db.prepare('DELETE FROM post_attachments WHERE post_id IN (SELECT value FROM json_each(?))').bind(idList),
      db.prepare('DELETE FROM posts WHERE id IN (SELECT value FROM json_each(?))').bind(idList),
      resetLocks,
    ]);
  }

  const { kept, pool } = await countRemaining(db);
  return {
    success: true,
    postsRemoved: ids.length === 0 ? 0 : changes(results, 7),
    metricsRemoved: changes(results, 0) + (ids.length === 0 ? 0 : changes(results, 4)),
    languageRemoved: changes(results, 1) + (ids.length === 0 ? 0 : changes(results, 5)),
    attachmentsRemoved: ids.length === 0 ? 0 : changes(results, 6),
    referencesDetached: ids.length === 0 ? 0 : changes(results, 2) + changes(results, 3),
    locksRemoved: changes(results, ids.length === 0 ? 2 : 8),
    remotePostsKept: kept,
    poolPostsRemaining: pool,
    // With no metrics rows left, /api/federated/posts takes its documented
    // cold-start branch: every published remote post without a pool row is
    // served newest-first until a scan writes metrics again.
    feedBehavior: kept > 0 ? 'chronological-fallback' : 'empty-until-discovery',
  };
}
