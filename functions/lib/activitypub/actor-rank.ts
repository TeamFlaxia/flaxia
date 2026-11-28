/**
 * PageRank-like reputation for ActivityPub actors.
 *
 * The graph is built only from interactions we already observed locally:
 * local follows, accepted follow relationships in both directions, and likes
 * or emoji reactions on posts whose author is a known actor. Ranking is
 * derived data — discovery falls back to `fetched_at` when a rank is absent.
 *
 * Pure math and D1 row extraction live here so both can be tested without a
 * Worker. Every query is prepared and no query interpolates user input.
 */
import type { Db } from '../ports/index.ts';
import { actorUrl } from './actor.ts';

export interface ActorEdge {
  from: string;
  to: string;
}

export interface PageRankOptions {
  damping?: number;
  iterations?: number;
  /** Bounds the graph so a hostile database cannot make the cron unbounded. */
  maxNodes?: number;
}

export interface RankingEnv {
  DB: Db;
  BASE_URL?: string;
}

export interface RankingResult {
  nodes: number;
  edges: number;
  updatedAt: string;
}

export const DEFAULT_DAMPING = 0.85;
export const DEFAULT_ITERATIONS = 12;
export const MAX_RANK_NODES = 5000;

/** Only absolute web URLs can identify an actor; local user ids cannot. */
export function isActorUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

const isLocalActor = (value: unknown, baseUrl: string): value is string => {
  if (!isActorUrl(value)) return false;
  try {
    return new URL(value).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
};

function addEdge(edges: ActorEdge[], seen: Set<string>, from: string, to: string): void {
  if (from === to || !isActorUrl(from) || !isActorUrl(to)) return;
  const key = `${from}\u0000${to}`;
  if (seen.has(key)) return;
  seen.add(key);
  edges.push({ from, to });
}

/**
 * Read all five interaction tables into actor-to-actor edges.
 *
 * `follows` holds local user ids, so local usernames are resolved through
 * `users` and turned into the canonical `/api/actors/:username` URLs. Rows
 * that are not actor URLs (or do not name a local author) are ignored.
 */
export async function buildActorEdges(db: Db, baseUrl = 'https://flaxia.app'): Promise<ActorEdge[]> {
  const edges: ActorEdge[] = [];
  const seen = new Set<string>();
  const local = (username: unknown): string | null =>
    typeof username === 'string' && username ? actorUrl(baseUrl, username) : null;

  const follows = await db
    .prepare(
      `SELECT follower.username AS from_user, followee.username AS to_user
       FROM follows
       JOIN users follower ON follower.id = follows.follower_id
       JOIN users followee ON followee.id = follows.followee_id`,
    )
    .all<{ from_user: string | null; to_user: string | null }>();
  for (const row of follows.results ?? []) {
    const from = local(row.from_user);
    const to = local(row.to_user);
    if (from && to) addEdge(edges, seen, from, to);
  }

  const following = await db
    .prepare(
      `SELECT u.username AS from_user, f.target_actor_url AS to_actor
       FROM ap_following f JOIN users u ON u.id = f.local_user_id
       WHERE f.status = 'accepted' AND f.target_actor_url IS NOT NULL`,
    )
    .all<{ from_user: string | null; to_actor: string | null }>();
  for (const row of following.results ?? []) {
    const from = local(row.from_user);
    if (from && isActorUrl(row.to_actor)) addEdge(edges, seen, from, row.to_actor);
  }

  const followers = await db
    .prepare(
      `SELECT af.actor_url AS from_actor, u.username AS to_user
       FROM ap_followers af JOIN users u ON u.id = af.local_user_id
       WHERE (af.status = 'accepted' OR af.status IS NULL) AND af.actor_url IS NOT NULL`,
    )
    .all<{ from_actor: string | null; to_user: string | null }>();
  for (const row of followers.results ?? []) {
    const to = local(row.to_user);
    if (to && isActorUrl(row.from_actor)) addEdge(edges, seen, row.from_actor, to);
  }

  const likes = await db
    .prepare(
      `SELECT l.actor_id AS from_actor, p.actor_id AS to_actor
       FROM likes l JOIN posts p ON p.id = l.post_id
       WHERE l.actor_id IS NOT NULL AND p.actor_id IS NOT NULL`,
    )
    .all<{ from_actor: string | null; to_actor: string | null }>();
  for (const row of likes.results ?? []) {
    if (isActorUrl(row.from_actor) && isLocalActor(row.to_actor, baseUrl)) {
      addEdge(edges, seen, row.from_actor, row.to_actor);
    }
  }

  const reactions = await db
    .prepare(
      `SELECT r.user_id AS from_actor, p.actor_id AS to_actor
       FROM reactions r JOIN posts p ON p.id = r.post_id
       WHERE r.user_id IS NOT NULL AND p.actor_id IS NOT NULL`,
    )
    .all<{ from_actor: string | null; to_actor: string | null }>();
  for (const row of reactions.results ?? []) {
    // Reactions are stored under a local user id most of the time; only an
    // actor URL denotes a remote reactor.
    if (isActorUrl(row.from_actor) && isLocalActor(row.to_actor, baseUrl)) {
      addEdge(edges, seen, row.from_actor, row.to_actor);
    }
  }

  return edges;
}

/**
 * Keep the highest-degree nodes when the graph is unexpectedly large.
 * Ties are broken by URL so the result is replay-stable.
 */
export function boundActorEdges(edges: readonly ActorEdge[], maxNodes = MAX_RANK_NODES): ActorEdge[] {
  const degree = new Map<string, number>();
  const unique: ActorEdge[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    if (!isActorUrl(edge?.from) || !isActorUrl(edge?.to) || edge.from === edge.to) continue;
    const key = `${edge.from}\u0000${edge.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(edge);
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }
  if (degree.size <= maxNodes) return unique;
  const kept = new Set(
    [...degree.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, maxNodes)
      .map(([node]) => node),
  );
  return unique.filter((edge) => kept.has(edge.from) && kept.has(edge.to));
}

/**
 * Standard damped PageRank with uniform teleportation and dangling-mass
 * redistribution. Invalid options or non-finite results fail closed with an
 * empty map; no partial scores are returned. Iterations are capped at 64.
 */
export function computePageRank(edges: readonly ActorEdge[], options: PageRankOptions = {}): Map<string, number> {
  const damping = options.damping ?? DEFAULT_DAMPING;
  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  const maxNodes = options.maxNodes ?? MAX_RANK_NODES;
  if (!Number.isFinite(damping) || damping <= 0 || damping >= 1) return new Map();
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 64) return new Map();
  if (!Number.isInteger(maxNodes) || maxNodes < 1) return new Map();

  const bounded = boundActorEdges(edges, maxNodes);
  const nodes = new Set<string>();
  for (const edge of bounded) {
    nodes.add(edge.from);
    nodes.add(edge.to);
  }
  if (nodes.size === 0) return new Map();

  const outLinks = new Map<string, string[]>();
  for (const node of nodes) outLinks.set(node, []);
  for (const edge of bounded) outLinks.get(edge.from)?.push(edge.to);

  const count = nodes.size;
  let rank = new Map<string, number>([...nodes].map((node) => [node, 1 / count]));
  for (let step = 0; step < iterations; step += 1) {
    const incoming = new Map<string, number>([...nodes].map((node) => [node, 0]));
    let danglingMass = 0;
    for (const node of nodes) {
      const targets = outLinks.get(node) ?? [];
      if (targets.length === 0) {
        danglingMass += rank.get(node) ?? 0;
        continue;
      }
      const share = (rank.get(node) ?? 0) / targets.length;
      for (const target of targets) incoming.set(target, (incoming.get(target) ?? 0) + share);
    }
    const base = (1 - damping) / count + (damping * danglingMass) / count;
    const next = new Map<string, number>();
    for (const node of nodes) {
      const value = base + damping * (incoming.get(node) ?? 0);
      if (!Number.isFinite(value) || value < 0) return new Map();
      next.set(node, value);
    }
    rank = next;
  }

  const total = [...rank.values()].reduce((sum, value) => sum + value, 0);
  if (!Number.isFinite(total) || total <= 0) return new Map();
  const normalized = [...rank.entries()].map(([node, value]) => [node, value / total] as const);
  normalized.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return new Map(normalized);
}

/** Domain stored alongside a rank; null for a malformed actor id. */
export function actorDomain(actorId: string): string | null {
  try {
    const host = new URL(actorId).hostname.toLowerCase().replace(/\.$/, '');
    return host || null;
  } catch {
    return null;
  }
}

/**
 * Recompute every rank from scratch and publish it in one atomic batch.
 * On any error the old rows remain, so discovery keeps using the last good
 * scores instead of a half-written graph.
 */
export async function runActorRanking(env: RankingEnv): Promise<RankingResult> {
  const baseUrl = env.BASE_URL ?? 'https://flaxia.app';
  const edges = await buildActorEdges(env.DB, baseUrl);
  const ranks = computePageRank(edges);
  const updatedAt = new Date().toISOString();
  const statements = [env.DB.prepare('DELETE FROM ap_actor_rank')];
  for (const [actorId, rank] of ranks) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO ap_actor_rank (actor_id, domain, rank, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(actor_id) DO UPDATE SET domain = excluded.domain,
             rank = excluded.rank, updated_at = excluded.updated_at`,
      ).bind(actorId, actorDomain(actorId), rank, updatedAt),
    );
  }
  await env.DB.batch(statements);
  return { nodes: ranks.size, edges: edges.length, updatedAt };
}
