/**
 * Bounded engagement counts for federated posts.
 *
 * Outbox Notes never carry like counts and only expose the Announce activities
 * on the page they were read from. To rank popular remote posts properly we
 * dereference the Note and read its `likes`, `shares` and `replies` collections.
 * Every request goes through the shared SSRF-guarded federation fetcher, the
 * collections stay on the Note's own host, and the whole run is bounded by a
 * fetch cap, a concurrency cap, a per-fetch timeout and a total deadline.
 *
 * Nothing is persisted here: a failed or blocked fetch returns `null` so the
 * caller keeps the values it already has. `replies` is exposed for callers and
 * tests but is deliberately not stored — `ap_pool_metrics` has no replies
 * column and we do not want a migration for a ranking signal.
 */
import { checkUrlForSsrf } from '../url-guard.ts';
import { type FederationEnv, fetchActivityPubJson } from './fetch.ts';
import { recordOf, sameHost, urlOf } from './pool-normalize.ts';

export interface EngagementCounts {
  favourites: number;
  reblogs: number;
  replies: number;
}

export interface EngagementOptions {
  /** Maximum Note/collection documents fetched across the whole run. */
  maxFetches?: number;
  /** Maximum simultaneous fetches. */
  maxConcurrency?: number;
  /** Timeout of each individual document fetch. */
  timeoutMs?: number;
  /** Deadline for the whole discovery run. */
  budgetMs?: number;
  /** Outer abort signal (e.g. a cancelled request). */
  signal?: AbortSignal;
}

export interface EngagementReader {
  /** Counts for one Note, or `null` when any part of the fetch failed. */
  read(objectUrl: string, domain: string): Promise<EngagementCounts | null>;
}

export const ENGAGEMENT_TIMEOUT_MS = 4_000;
export const ENGAGEMENT_MAX_CONCURRENCY = 3;
export const ENGAGEMENT_MAX_FETCHES_PER_RUN = 40;
export const ENGAGEMENT_RUN_BUDGET_MS = 2_000;
/** Reject absurd counters from a peer rather than skewing the pool forever. */
export const MAX_ENGAGEMENT_COUNT = 1_000_000;

function safeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.floor(value), MAX_ENGAGEMENT_COUNT);
}

/**
 * Count a collection that may be inlined (`totalItems` or an item array) or
 * referenced by a URL. A collection URL is fetched at most once and only from
 * the Note's own host; the shared fetcher re-checks SSRF on every hop.
 */
function countInline(value: unknown): number | null {
  const record = recordOf(value);
  if (!record) return null;
  if (record.totalItems !== undefined) return safeCount(record.totalItems);
  const items = record.orderedItems ?? record.items;
  if (Array.isArray(items)) return Math.min(items.length, MAX_ENGAGEMENT_COUNT);
  // Mastodon wraps the replies collection in `collection`.
  const nested = recordOf(record.collection);
  if (nested) {
    if (nested.totalItems !== undefined) return safeCount(nested.totalItems);
    const nestedItems = nested.orderedItems ?? nested.items;
    if (Array.isArray(nestedItems)) return Math.min(nestedItems.length, MAX_ENGAGEMENT_COUNT);
  }
  return null;
}

function collectionUrl(value: unknown): string | null {
  const record = recordOf(value);
  const candidate = urlOf(value) ?? urlOf(record?.id) ?? urlOf(record?.href) ?? urlOf(recordOf(record?.collection)?.id);
  return candidate?.toString() ?? null;
}

/**
 * Create one budgeted reader for a discovery run. All Notes and collection
 * pages of that run share the same deadline and fetch cap, so a hostile peer
 * cannot turn a 20-instance crawl into unbounded cross-origin requests.
 */
export function createEngagementReader(env: FederationEnv, options: EngagementOptions = {}): EngagementReader {
  const maxFetches = Math.max(0, options.maxFetches ?? ENGAGEMENT_MAX_FETCHES_PER_RUN);
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? ENGAGEMENT_MAX_CONCURRENCY);
  const timeoutMs = Math.max(1, options.timeoutMs ?? ENGAGEMENT_TIMEOUT_MS);
  const deadline = AbortSignal.timeout(Math.max(1, options.budgetMs ?? ENGAGEMENT_RUN_BUDGET_MS));
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;

  let used = 0;
  let active = 0;
  const waiting: Array<() => void> = [];
  const wakeAll = () => {
    while (waiting.length > 0) waiting.shift()?.();
  };
  signal.addEventListener('abort', wakeAll, { once: true });

  /** Reserve one fetch slot; returns false when the run budget is exhausted. */
  const acquire = async (): Promise<boolean> => {
    if (signal.aborted || used >= maxFetches) return false;
    while (active >= maxConcurrency) {
      if (signal.aborted) return false;
      await new Promise<void>((resolve) => waiting.push(resolve));
      if (signal.aborted) return false;
    }
    used++;
    active++;
    return true;
  };

  const getJson = async (url: string): Promise<Record<string, unknown> | null> => {
    if (!(await acquire())) return null;
    try {
      if (signal.aborted) return null;
      return await fetchActivityPubJson(url, env, {
        timeoutMs,
        signal,
        headers: { Accept: 'application/activity+json, application/ld+json' },
      });
    } catch {
      return null;
    } finally {
      active--;
      waiting.shift()?.();
    }
  };

  const countCollection = async (value: unknown, domain: string): Promise<number> => {
    const inline = countInline(value);
    if (inline !== null) return inline;
    const candidate = collectionUrl(value);
    if (!candidate) return 0;
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      return 0;
    }
    // A Note must not make us fetch another host (or an internal address).
    if (!sameHost(url, domain) || checkUrlForSsrf(url)) return 0;
    const document = await getJson(url.toString());
    return document ? (countInline(document) ?? 0) : 0;
  };

  return {
    async read(objectUrl: string, domain: string): Promise<EngagementCounts | null> {
      let url: URL;
      try {
        url = new URL(objectUrl);
      } catch {
        return null;
      }
      if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !sameHost(url, domain)) return null;
      if (checkUrlForSsrf(url)) return null;
      const note = await getJson(url.toString());
      if (!note) return null;
      const [favourites, reblogs, replies] = await Promise.all([
        countCollection(note.likes, domain),
        countCollection(note.shares ?? note.announces, domain),
        countCollection(note.replies, domain),
      ]);
      return { favourites, reblogs, replies };
    },
  };
}
