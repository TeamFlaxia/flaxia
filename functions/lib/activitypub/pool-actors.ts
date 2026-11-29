/**
 * Deterministic actor selection for the generic ActivityPub pool.
 *
 * Domains come from known actors plus operator seeds; actors on a domain are
 * ordered by their persisted PageRank (falling back to fetch time). Seed actors
 * are always included and always get their own budget, even when they have no
 * rank yet. Every URL is validated before it can be fetched.
 */
import type { Db } from '../ports/index.ts';
import { checkUrlForSsrf } from '../url-guard.ts';
import { type FederationEnv, isPrivatePeerAllowed } from './fetch.ts';
import { canonical, type PoolActorInfo, sameHost, urlOf } from './pool-normalize.ts';

export interface PoolActor extends PoolActorInfo {
  inboxUrl: string;
  summary: string | null;
  seed: boolean;
}

export interface SeedActor {
  domain: string;
  /** Absolute actor URL, or null for a handle that needs WebFinger. */
  actorUrl: string | null;
  handle: string | null;
}

export interface PoolActorEnv extends FederationEnv {
  DB: Db;
  AP_POOL_SEED_DOMAINS?: string;
  AP_POOL_SEED_ACTORS?: string;
}

/** Working general/Japanese instances. Mastodon JP is dead; do not revive it. */
export const SEED_DOMAINS = [
  'mastodon.social',
  'mastodon.online',
  'fosstodon.org',
  'tech.lgbt',
  'mstdn.jp',
  'mstdn.plus',
];

export const MAX_POSTS_PER_ACTOR = 5;
export const MAX_DOMAIN_TOTAL = 40;
export const MAX_DOMAIN_GENERAL = 24;
export const MAX_DOMAIN_SEED = 16;
export const MAX_OUTBOX_PAGES = 3;
/** Enough actors to fill the general budget without over-fetching a domain. */
export const GENERAL_ACTORS_PER_DOMAIN = 8;

/** Split a per-domain cap into a general and a reserved seed/language quota. */
export function domainBudgets(perDomain = MAX_DOMAIN_TOTAL): { general: number; seed: number; total: number } {
  const total = Math.max(0, perDomain);
  const general = Math.min(MAX_DOMAIN_GENERAL, Math.ceil(total * 0.6));
  return { general, seed: Math.max(0, Math.min(MAX_DOMAIN_SEED, total - general)), total };
}

/** Normalize a domain from the actor table or the operator seed list. */
export function poolDomain(raw: unknown, env: FederationEnv): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!value || value.length > 253 || value.includes('..') || !/^[a-z0-9.-]+(?::\d{1,5})?$/.test(value)) return null;
  try {
    const url = new URL(`https://${value}`);
    if (url.origin !== `https://${value}`) return null;
    return !isPrivatePeerAllowed(env, url.hostname) && checkUrlForSsrf(url) ? null : value;
  } catch {
    return null;
  }
}

/** Same validation for an actor URL: public origin, matching domain, no SSRF. */
export function validActorUrl(value: unknown, domain: string, env: FederationEnv): string | null {
  const url = urlOf(value);
  if (!url || !sameHost(url, domain)) return null;
  if (!isPrivatePeerAllowed(env, url.hostname) && checkUrlForSsrf(url)) return null;
  return canonical(url);
}

/** Parse `AP_POOL_SEED_ACTORS`: absolute actor URLs or `@user@domain` handles. */
export function parseSeedActors(env: PoolActorEnv): SeedActor[] {
  const raw = env.AP_POOL_SEED_ACTORS?.trim();
  if (!raw) return [];
  const seeds: SeedActor[] = [];
  const seen = new Set<string>();
  for (const entry of raw.split(',')) {
    const value = entry.trim();
    if (!value) continue;
    const handle = /^@?([A-Za-z0-9_]{1,30})@([a-z0-9.-]+(?::\d{1,5})?)$/i.exec(value);
    const domain = poolDomain(handle ? handle[2] : urlOf(value)?.host, env);
    if (!domain) continue;
    const actorUrl = handle ? null : validActorUrl(value, domain, env);
    if (handle && !actorUrl && !/^[A-Za-z0-9_]{1,30}$/.test(handle[1])) continue;
    const key = actorUrl ?? `${handle?.[1]}@${domain}`;
    if (seen.has(key)) continue;
    seen.add(key);
    seeds.push({ domain, actorUrl, handle: handle?.[1] ?? null });
  }
  return seeds;
}

/** Seed domains first, then known actor domains, up to the instance cap. */
export async function discoverInstances(env: PoolActorEnv, max: number): Promise<string[]> {
  const domains = new Set<string>();
  for (const seed of parseSeedActors(env)) domains.add(seed.domain);
  const configured = env.AP_POOL_SEED_DOMAINS?.trim();
  for (const seed of configured ? configured.split(',') : SEED_DOMAINS) {
    const domain = poolDomain(seed, env);
    if (domain) domains.add(domain);
  }
  try {
    const rows = await env.DB.prepare('SELECT DISTINCT domain FROM ap_actors WHERE domain IS NOT NULL').all<{
      domain: string | null;
    }>();
    for (const row of rows.results ?? []) {
      const domain = poolDomain(row.domain, env);
      if (domain) domains.add(domain);
    }
  } catch (error) {
    console.error('Could not read pool seed domains:', (error as Error).message);
  }
  return [...domains].slice(0, max);
}

/**
 * Ranked actor selection. The LEFT JOIN is deliberate: an actor without a
 * score still participates, ordered by its last fetch time, and a seed actor
 * keeps its reserved slot even when its rank is zero.
 */
export async function selectActorsForDomain(
  env: PoolActorEnv,
  domain: string,
  seeds: readonly SeedActor[],
): Promise<PoolActor[]> {
  const rows = await env.DB.prepare(
    `SELECT a.actor_url, a.inbox_url, a.preferred_username, a.display_name, a.icon_url, a.summary
     FROM ap_actors a LEFT JOIN ap_actor_rank r ON r.actor_id = a.actor_url
     WHERE a.domain = ?
     ORDER BY COALESCE(r.rank, 0) DESC, a.fetched_at DESC
     LIMIT ?`,
  )
    .bind(domain, GENERAL_ACTORS_PER_DOMAIN)
    .all<{
      actor_url: string | null;
      inbox_url: string | null;
      preferred_username: string | null;
      display_name: string | null;
      icon_url: string | null;
      summary: string | null;
    }>();

  const actors: PoolActor[] = [];
  const seen = new Set<string>();
  // Seed actors go first so their reserved budget cannot be spent by a
  // high-ranked general actor that happens to have a busy outbox.
  for (const seed of seeds.filter((entry) => entry.domain === domain)) {
    if (!seed.actorUrl) continue;
    const actorUrl = validActorUrl(seed.actorUrl, domain, env);
    if (!actorUrl || seen.has(actorUrl)) continue;
    seen.add(actorUrl);
    actors.push({
      actorUrl,
      domain,
      username: `${actorUrl.split('/').filter(Boolean).pop()}@${domain}`,
      displayName: null,
      iconUrl: null,
      summary: null,
      inboxUrl: `${actorUrl}/inbox`,
      seed: true,
    });
  }
  for (const row of rows.results ?? []) {
    const actorUrl = validActorUrl(row.actor_url, domain, env);
    if (!actorUrl || seen.has(actorUrl)) continue;
    seen.add(actorUrl);
    actors.push({
      actorUrl,
      domain,
      username: `${row.preferred_username ?? 'unknown'}@${domain}`,
      displayName: row.display_name,
      iconUrl: urlOf(row.icon_url)?.toString() ?? null,
      summary: row.summary,
      inboxUrl: validActorUrl(row.inbox_url, domain, env) ?? `${actorUrl}/inbox`,
      seed: seeds.some((seed) => seed.domain === domain && seed.actorUrl === actorUrl),
    });
  }
  return actors;
}
