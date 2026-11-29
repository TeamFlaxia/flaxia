/**
 * Operator-triggered ActivityPub investigation ("強制調査").
 *
 * Recomputes the actor PageRank and then runs one full-sized popularity-pool
 * discovery. Unlike the viewer-facing cold-start path this does not consult
 * the on-demand cooldown, and unlike the hourly worker it can be run on demand
 * from the admin UI. Both steps reuse the existing helpers: no discovery or
 * ranking logic is duplicated here.
 */
import type { ForceFederationScanResponse } from '../../../shared/types/admin-federation.ts';
import type { Db } from '../ports/index.ts';
import { type RankingEnv, type RankingResult, runActorRanking } from './actor-rank.ts';
import { type PoolEnv, type PoolOptions, type PoolResult, runPoolDiscovery } from './ap-pool.ts';

/** Separate from the viewer lock/cooldown: an admin scan must ignore those. */
export const FORCED_SCAN_LOCK_KEY = 'ap:pool:forced-scan';
/** Safety net only; the lock is released as soon as the run finishes. */
const FORCED_SCAN_LOCK_TTL_MS = 15 * 60 * 1000;
const TOP_ACTORS_LIMIT = 10;

/** Operator-sized run: the hourly worker's bounds, not the 4-instance cold start. */
export const ADMIN_SCAN_OPTIONS: Required<PoolOptions> = {
  maxInstances: 20,
  maxPostsPerInstance: 40,
  maxTotal: 500,
  maxRefreshes: 500,
};

export interface ForcedScanDeps {
  rank: (env: RankingEnv) => Promise<RankingResult>;
  discover: (env: PoolEnv, options: Required<PoolOptions>) => Promise<PoolResult>;
}

/** Injectable seam so the orchestration can be tested without network access. */
export const forcedScanDeps: ForcedScanDeps = {
  rank: (env) => runActorRanking(env),
  discover: (env, options) => runPoolDiscovery(env, options),
};

export type ForcedScanOutcome = { ok: true; data: ForceFederationScanResponse } | { ok: false; reason: 'busy' };

/** D1's primary key makes concurrent operator scans mutually exclusive. */
async function acquireLock(db: Db, now: number): Promise<string | null> {
  await db.prepare('DELETE FROM ap_discovery_locks WHERE expires_at <= ?').bind(now).run();
  const owner = crypto.randomUUID();
  const result = await db
    .prepare('INSERT OR IGNORE INTO ap_discovery_locks (key, owner, expires_at) VALUES (?, ?, ?)')
    .bind(FORCED_SCAN_LOCK_KEY, owner, now + FORCED_SCAN_LOCK_TTL_MS)
    .run();
  return (result.meta?.changes ?? 0) > 0 ? owner : null;
}

async function readTopActors(db: Db): Promise<ForceFederationScanResponse['topActors']> {
  const rows = await db
    .prepare('SELECT actor_id, domain, rank FROM ap_actor_rank ORDER BY rank DESC, actor_id ASC LIMIT ?')
    .bind(TOP_ACTORS_LIMIT)
    .all<{ actor_id: string; domain: string | null; rank: number }>();
  return (rows.results ?? []).map((row) => ({
    actorId: row.actor_id,
    domain: row.domain,
    rank: row.rank,
  }));
}

export async function runForcedFederationScan(
  env: PoolEnv,
  deps: ForcedScanDeps = forcedScanDeps,
  now = Date.now(),
): Promise<ForcedScanOutcome> {
  const owner = await acquireLock(env.DB, now);
  if (!owner) return { ok: false, reason: 'busy' };

  try {
    const ranking = await deps.rank({ DB: env.DB, BASE_URL: env.BASE_URL });
    // Deliberately call the pool runner directly: discoverForEmptyFeed() would
    // check ONDEMAND_COOLDOWN_KEY and use the tiny cold-start options.
    const discovery = await deps.discover(env, ADMIN_SCAN_OPTIONS);
    const topActors = await readTopActors(env.DB);
    return {
      ok: true,
      data: {
        success: true,
        startedAt: new Date(now).toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - now,
        ranking,
        discovery,
        topActors,
      },
    };
  } finally {
    // Owner-guarded release: a stale/timed-out run must never delete another
    // operator's lock. A release failure is logged, not surfaced as a scan
    // failure — the safety-net TTL will reclaim the row.
    try {
      await env.DB.prepare('DELETE FROM ap_discovery_locks WHERE key = ? AND owner = ?')
        .bind(FORCED_SCAN_LOCK_KEY, owner)
        .run();
    } catch (error) {
      console.error('Forced federation scan lock release failed:', (error as Error).message);
    }
  }
}
