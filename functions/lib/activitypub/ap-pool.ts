/** Federated popularity pool: public ActivityPub Notes from known instances. */
import type { Db, DbStatement } from '../ports/index.ts';
import type { RemoteAttachment } from './attachments.ts';
import { createEngagementReader } from './engagement.ts';
import {
  discoverInstances,
  domainBudgets,
  type PoolActor,
  type PoolActorEnv,
  parseSeedActors,
  type SeedActor,
  selectActorsForDomain,
} from './pool-actors.ts';
import { currentScore, normalizeApNote } from './pool-normalize.ts';
import { type DiscoveredStatus, fetchOutboxStatuses, resolveSeedActor } from './pool-outbox.ts';

export {
  domainBudgets,
  MAX_DOMAIN_GENERAL,
  MAX_DOMAIN_SEED,
  MAX_DOMAIN_TOTAL,
  MAX_POSTS_PER_ACTOR,
  parseSeedActors,
  SEED_DOMAINS,
} from './pool-actors.ts';
export type { PoolActorInfo } from './pool-normalize.ts';
export { computePoolScore, detectedLanguage, normalizeApNote, normalizeMastodonStatus } from './pool-normalize.ts';
export { prunePool } from './pool-prune.ts';

export const POOL_JOIN_SQL = 'LEFT JOIN ap_pool_metrics pm ON pm.post_id = p.id';
export const POOL_SCORE_SQL = 'COALESCE(pm.score, 0)';
export interface PoolEnv extends PoolActorEnv {
  DB: Db;
  /** Comma-separated actor URLs (or @user@domain handles) with reserved slots. */
  AP_POOL_SEED_ACTORS?: string;
  AP_POOL_PREFERRED_LANGUAGE?: string;
}
export type PoolResult = {
  instances: number;
  fetched: number;
  /** Insertions plus refreshes; kept for the cron log and existing callers. */
  stored: number;
  /** How many of `stored` were brand-new pool rows. Insert budget counts these. */
  inserted: number;
  /** How many of `stored` were refreshes of an existing pool row. */
  refreshed: number;
  skipped: number;
  errors: number;
};
export type PoolOptions = {
  maxInstances?: number;
  maxPostsPerInstance?: number;
  maxTotal?: number;
  maxRefreshes?: number;
};

const MAX_REFRESHES_PER_RUN = 500;

/** First configured language, with Japanese as the default pool preference. */
export function preferredPoolLanguage(env: Pick<PoolEnv, 'AP_POOL_PREFERRED_LANGUAGE'>): string {
  const raw = env.AP_POOL_PREFERRED_LANGUAGE?.trim().toLowerCase();
  return raw ? raw.split(',')[0].trim() || 'ja' : 'ja';
}

async function upsertPoolActor(db: Db, actor: PoolActor): Promise<void> {
  await db
    .prepare(`INSERT INTO ap_actors (actor_url, inbox_url, shared_inbox_url, public_key_pem, preferred_username,
      display_name, icon_url, domain, summary, fetched_at)
      VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(actor_url) DO UPDATE SET
        preferred_username = COALESCE(ap_actors.preferred_username, excluded.preferred_username),
        display_name = COALESCE(ap_actors.display_name, excluded.display_name),
        icon_url = COALESCE(ap_actors.icon_url, excluded.icon_url),
        domain = COALESCE(ap_actors.domain, excluded.domain),
        summary = COALESCE(ap_actors.summary, excluded.summary),
        inbox_url = COALESCE(ap_actors.inbox_url, excluded.inbox_url)`)
    .bind(
      actor.actorUrl,
      actor.inboxUrl,
      actor.username?.split('@')[0] ?? 'unknown',
      actor.displayName,
      actor.iconUrl,
      actor.domain,
      actor.summary,
    )
    .run();
}

/**
 * Attachment rows for a discovered post. The guards keep a stale/racing post
 * from gaining rows when its insert was ignored; the per-URL guard also makes
 * repeated refreshes idempotent. URLs are only ever stored as links: no bytes
 * are fetched and no remote code is executed.
 */
function attachmentStatements(
  env: PoolEnv,
  postId: string,
  objectId: string,
  attachments: readonly RemoteAttachment[],
): DbStatement[] {
  return attachments.map((attachment, index) =>
    env.DB.prepare(`INSERT OR IGNORE INTO post_attachments (post_id, r2_key, kind, position)
      SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM posts WHERE id = ? AND ap_object_id = ?)
      AND NOT EXISTS (SELECT 1 FROM post_attachments WHERE post_id = ? AND r2_key = ?)`).bind(
      postId,
      attachment.url,
      attachment.kind,
      index + 1,
      postId,
      objectId,
      postId,
      attachment.url,
    ),
  );
}

/** `'refreshed'` counts separately from a newly `'inserted'` pool row. */
type StoreOutcome = 'inserted' | 'refreshed' | null;
type StoreBudget = { canInsert: boolean; canRefresh: boolean };

/** Store one Note, or refresh an existing pool row. Inbox posts are left alone. */
async function storeDiscoveredStatus(
  env: PoolEnv,
  entry: DiscoveredStatus,
  instance: string,
  baseUrl: string,
  preferred: string,
  budget: StoreBudget,
): Promise<StoreOutcome> {
  const normalized = normalizeApNote(entry.status, entry.actor, baseUrl, preferred);
  if (!normalized) return null;
  const objectId = normalized.post.ap_object_id as string;
  const blocked = await env.DB.prepare('SELECT 1 AS blocked FROM ap_blocks WHERE actor_url = ? LIMIT 1')
    .bind(entry.actor.actorUrl)
    .first();
  if (blocked) return null;
  const existing = await env.DB.prepare('SELECT id FROM posts WHERE ap_object_id = ?')
    .bind(objectId)
    .first<{ id: string }>();
  // The score depends on the current clock: recompute it on every discovery,
  // otherwise a viral post keeps its original boost and never decays.
  const score = currentScore(normalized.metrics, String(normalized.post.created_at));
  // Go through Date.now() so tests can pin the clock deterministically.
  const fetchedAt = new Date(Date.now()).toISOString();
  if (existing) {
    // A Note received through the inbox has no pool metrics: it belongs to a
    // followed actor's timeline, not public discovery. Only rows the pool
    // created (marked by a metrics row) are refreshed.
    const poolRow = await env.DB.prepare('SELECT post_id FROM ap_pool_metrics WHERE post_id = ?')
      .bind(existing.id)
      .first();
    if (!poolRow || !budget.canRefresh) return null;
    // A blocked/failed engagement fetch must not erase the counts from a
    // previous successful refresh. The rest of the row (instance, fetched_at)
    // still updates so the pool knows the actor was seen again.
    let favourites = normalized.metrics.favourites;
    let reblogs = normalized.metrics.reblogs;
    if (entry.engagementAttempted && !entry.engagement) {
      const previous = await env.DB.prepare('SELECT favourites, reblogs FROM ap_pool_metrics WHERE post_id = ?')
        .bind(existing.id)
        .first<{ favourites: number; reblogs: number }>();
      if (previous) {
        favourites = previous.favourites;
        reblogs = previous.reblogs;
      }
    }
    // The freshness term must still decay with the clock, even when the
    // engagement counters came from a previous successful fetch.
    const refreshScore = currentScore(
      { ...normalized.metrics, favourites, reblogs },
      String(normalized.post.created_at),
    );
    await upsertPoolActor(env.DB, entry.actor);
    await env.DB.prepare(`UPDATE ap_pool_metrics SET instance = ?, favourites = ?, reblogs = ?,
      score = ?, fetched_at = ? WHERE post_id = ?`)
      .bind(instance, favourites, reblogs, refreshScore, fetchedAt, existing.id)
      .run();
    // A later refresh that omits language must not wipe an earlier detection.
    await env.DB.prepare(`INSERT INTO ap_pool_language (post_id, language) VALUES (?, ?)
      ON CONFLICT(post_id) DO UPDATE SET language =
        CASE WHEN excluded.language = '' THEN ap_pool_language.language ELSE excluded.language END`)
      .bind(existing.id, normalized.metrics.language ?? '')
      .run();
    // Backfill posts the pool stored before attachments were imported. The
    // per-URL guard keeps repeated refreshes from duplicating media rows.
    if (normalized.attachments.length > 0) {
      await env.DB.batch(attachmentStatements(env, existing.id, objectId, normalized.attachments));
    }
    return 'refreshed';
  }
  if (!budget.canInsert) return null;
  await upsertPoolActor(env.DB, entry.actor);
  // Both writes must land together. A public post with an ap_object_id but no
  // metrics row is invisible to the ranked feed and can never be pruned; D1's
  // batch is atomic, so a failing metrics insert rolls the post back too.
  const insertPost = env.DB.prepare(`INSERT OR IGNORE INTO posts
    (id, user_id, username, text, hashtags, status, hidden, actor_id, ap_object_id, visibility, created_at)
    VALUES (?, '', ?, ?, ?, 'published', ?, ?, ?, 'public', ?)`).bind(
    normalized.post.id,
    normalized.post.username,
    normalized.post.text,
    normalized.post.hashtags,
    normalized.post.hidden,
    normalized.post.actor_id,
    objectId,
    normalized.post.created_at,
  );
  // `changes()` reflects the INSERT OR IGNORE above inside the same batch. The
  // EXISTS guard also prevents metrics for a post ignored because its id or
  // ap_object_id already existed, without relying on batch-local state.
  const insertMetrics = env.DB.prepare(`INSERT INTO ap_pool_metrics
    (post_id, instance, favourites, reblogs, score, fetched_at)
    SELECT ?, ?, ?, ?, ?, ?
    WHERE changes() > 0 AND EXISTS (SELECT 1 FROM posts WHERE id = ? AND ap_object_id = ?)
    ON CONFLICT(post_id) DO UPDATE SET instance = excluded.instance, favourites = excluded.favourites,
      reblogs = excluded.reblogs, score = excluded.score, fetched_at = excluded.fetched_at`).bind(
    normalized.post.id,
    instance,
    normalized.metrics.favourites,
    normalized.metrics.reblogs,
    score,
    fetchedAt,
    normalized.post.id,
    objectId,
  );
  // Language is kept in its own table so the post and its metrics never become
  // visible without the row the viewer-language ranking joins on.
  const insertLanguage = env.DB.prepare(`INSERT INTO ap_pool_language (post_id, language)
    SELECT ?, ? WHERE EXISTS (SELECT 1 FROM posts WHERE id = ? AND ap_object_id = ?)
    ON CONFLICT(post_id) DO UPDATE SET language = excluded.language`).bind(
    normalized.post.id,
    normalized.metrics.language ?? '',
    normalized.post.id,
    objectId,
  );
  // Attachment rows join the same atomic batch, so a post is never published
  // with only part of its media (or with media whose post insert rolled back).
  const [postWrite] = await env.DB.batch([
    insertPost,
    insertMetrics,
    insertLanguage,
    ...attachmentStatements(env, String(normalized.post.id), objectId, normalized.attachments),
  ]);
  // INSERT OR IGNORE may be a no-op; then this is not a new pool row and must
  // not be counted as an insertion.
  const changes = (postWrite as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 0;
  return changes > 0 ? 'inserted' : null;
}

/** Sample public Notes from every known actor and refresh their scores. */
export async function runPoolDiscovery(env: PoolEnv, options: PoolOptions = {}): Promise<PoolResult> {
  const maxInstances = Math.max(0, options.maxInstances ?? 20);
  const maxPostsPerInstance = Math.max(0, options.maxPostsPerInstance ?? 40);
  const maxTotal = Math.max(0, options.maxTotal ?? 500);
  const maxRefreshes = Math.max(0, options.maxRefreshes ?? MAX_REFRESHES_PER_RUN);
  const result: PoolResult = {
    instances: 0,
    fetched: 0,
    stored: 0,
    inserted: 0,
    refreshed: 0,
    skipped: 0,
    errors: 0,
  };
  if (!maxInstances || !maxPostsPerInstance || !maxTotal) return result;

  const seeds: SeedActor[] = parseSeedActors(env);
  const seedCache = new Map<string, PoolActor | null>();
  const perActor = new Map<string, number>();
  const baseUrl = env.BASE_URL ?? 'https://flaxia.app';
  const preferred = preferredPoolLanguage(env);
  // One reader for the whole run: it owns the fetch cap, concurrency and
  // deadline, so popular posts from one peer cannot starve the other domains.
  const engagement = createEngagementReader(env);

  for (const domain of await discoverInstances(env, maxInstances)) {
    const canInsert = result.inserted < maxTotal;
    const canRefresh = result.refreshed < maxRefreshes;
    if (!canInsert && !canRefresh) break;
    result.instances++;

    const budgets = domainBudgets(maxPostsPerInstance);
    let usedSeed = 0;
    let usedDomain = 0;
    try {
      const actors = await selectActorsForDomain(env, domain, seeds);
      const seenUrls = new Set(actors.map((actor) => actor.actorUrl));
      // Handle seeds have no actor URL yet; WebFinger resolves them here.
      for (const seed of seeds) {
        if (seed.domain !== domain || !seed.handle || seed.actorUrl) continue;
        const resolved = await resolveSeedActor(env, domain, seed, seedCache);
        if (resolved && !seenUrls.has(resolved.actorUrl)) {
          seenUrls.add(resolved.actorUrl);
          actors.push(resolved);
        }
      }
      // Seed actors are always sampled before general actors so the reserved
      // quota cannot be consumed by a busy high-ranked outbox.
      actors.sort((a, b) => Number(b.seed) - Number(a.seed));

      for (const actor of actors) {
        const actorCount = perActor.get(actor.actorUrl) ?? 0;
        // A seed always keeps its reserved slots; general actors may use any
        // seed slots left over after the seed pass.
        const quotaLeft = actor.seed ? budgets.seed - usedSeed : budgets.total - usedDomain;
        const maxPosts = Math.min(5, quotaLeft, actorCount >= 5 ? 0 : 5 - actorCount);
        if (maxPosts <= 0) {
          result.skipped++;
          continue;
        }
        try {
          const discovered = await fetchOutboxStatuses(env, actor, domain, maxPosts, engagement);
          result.fetched += discovered.statuses.length;
          result.skipped += discovered.skipped;
          for (const entry of discovered.statuses) {
            const count = perActor.get(entry.actor.actorUrl) ?? 0;
            const remainingSeed = budgets.seed - usedSeed;
            const quota = entry.actor.seed ? remainingSeed : budgets.total - usedDomain;
            const budget = { canInsert: result.inserted < maxTotal, canRefresh: result.refreshed < maxRefreshes };
            if (quota <= 0 || count >= 5 || usedDomain >= budgets.total || (!budget.canInsert && !budget.canRefresh)) {
              result.skipped++;
              continue;
            }
            try {
              const outcome = await storeDiscoveredStatus(env, entry, domain, baseUrl, preferred, budget);
              if (outcome) {
                result.stored++;
                if (outcome === 'inserted') result.inserted++;
                else result.refreshed++;
                usedDomain++;
                if (entry.actor.seed) usedSeed++;
                perActor.set(entry.actor.actorUrl, count + 1);
              } else result.skipped++;
            } catch (error) {
              console.error(`Could not store a pool Note from ${domain}:`, (error as Error).message);
              result.errors++;
            }
          }
        } catch (error) {
          console.error(`Pool outbox failed for ${actor.actorUrl}:`, (error as Error).message);
          result.errors++;
        }
      }
    } catch (error) {
      console.error(`Pool discovery failed for ${domain}:`, (error as Error).message);
      result.errors++;
    }
  }
  return result;
}
