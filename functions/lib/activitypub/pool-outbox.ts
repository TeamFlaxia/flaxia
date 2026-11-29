/**
 * Generic ActivityPub Outbox collection.
 *
 * Mastodon, Misskey and every other AP implementation are read through the
 * same three documents: the actor, its outbox collection and (optionally) a
 * WebFinger lookup for a handle seed. No vendor REST endpoint is contacted.
 * Every fetch goes through the shared SSRF-safe helper and every collection
 * page must stay on the actor's own host.
 */
import { checkUrlForSsrf } from '../url-guard.ts';
import { audienceEntries, isPublicAddress } from './context.ts';
import type { EngagementCounts, EngagementReader } from './engagement.ts';
import {
  type FederationEnv,
  fetchActivityPubJson,
  fetchFederationDocument,
  isPrivatePeerAllowed,
  normalizeActorSummary,
} from './fetch.ts';
import { MAX_OUTBOX_PAGES, type PoolActor, type SeedActor, validActorUrl } from './pool-actors.ts';
import { asRecords, canonical, firstString, recordOf, sameHost, urlOf } from './pool-normalize.ts';

export interface DiscoveredStatus {
  status: Record<string, unknown>;
  actor: PoolActor;
  /** Counts read from the remote Note's own engagement collections. */
  engagement?: EngagementCounts | null;
  /** True when a fetch was attempted (so a failed refresh must not wipe counts). */
  engagementAttempted?: boolean;
}

export interface OutboxResult {
  statuses: DiscoveredStatus[];
  skipped: number;
}

const MAX_COLLECTED_ENTRIES = 40;
const TIMEOUT_MS = 8000;

/** Origins to try for a WebFinger document (private test peers first). */
function instanceOrigins(env: FederationEnv, domain: string): string[] {
  const origins = [`https://${domain}`];
  const environment = (env.ENVIRONMENT ?? '').toLowerCase();
  const allowed = (env.AP_ALLOWED_PRIVATE_PEERS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if ((environment === 'test' || environment === 'development') && allowed.includes(domain.split(':')[0])) {
    origins.unshift(`http://${domain}`);
  }
  return origins;
}

/** WebFinger is only used to turn a handle seed into an actor URL. */
async function webfingerActorUrl(env: FederationEnv, domain: string, handle: string): Promise<string | null> {
  const resource = encodeURIComponent(`acct:${handle}@${domain}`);
  for (const origin of instanceOrigins(env, domain)) {
    const response = await fetchFederationDocument(`${origin}/.well-known/webfinger?resource=${resource}`, env, {
      headers: { Accept: 'application/jrd+json, application/json' },
      timeoutMs: TIMEOUT_MS,
    });
    if (!response?.ok) continue;
    let document: unknown;
    try {
      document = await response.json();
    } catch {
      continue;
    }
    const self = asRecords(recordOf(document)?.links).find(
      (link) => link.rel === 'self' && String(link.type).includes('activity+json'),
    );
    const actorUrl = validActorUrl(self?.href, domain, env);
    if (actorUrl) return actorUrl;
  }
  return null;
}

/** Resolve a seed actor URL from the seed itself or WebFinger, then its doc. */
export async function resolveSeedActor(
  env: FederationEnv,
  domain: string,
  seed: SeedActor,
  cache: Map<string, PoolActor | null>,
): Promise<PoolActor | null> {
  const key = `${domain}:${(seed.actorUrl ?? seed.handle ?? '').toLowerCase()}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  const fail = (): null => {
    cache.set(key, null);
    return null;
  };
  let actorUrl: string | null = null;
  if (seed.actorUrl) actorUrl = validActorUrl(seed.actorUrl, domain, env);
  else if (seed.handle) actorUrl = await webfingerActorUrl(env, domain, seed.handle);
  if (!actorUrl) return fail();
  const document = await fetchActivityPubJson(actorUrl, env, { sameOrigin: true, timeoutMs: TIMEOUT_MS });
  const documentId = urlOf(document?.id);
  if (documentId && canonical(documentId) !== actorUrl) return fail();
  const inbox = validActorUrl(document?.inbox, domain, env);
  const username = seed.handle ?? actorUrl.split('/').filter(Boolean).pop() ?? 'unknown';
  const actor: PoolActor = {
    actorUrl,
    domain,
    username: `${username}@${domain}`,
    displayName: firstString(document?.name, document?.preferredUsername),
    iconUrl: urlOf(recordOf(document?.icon)?.url)?.toString() ?? urlOf(document?.icon)?.toString() ?? null,
    summary: normalizeActorSummary(document?.summary),
    inboxUrl: inbox ?? `${actorUrl}/inbox`,
    seed: true,
  };
  cache.set(key, actor);
  return actor;
}

/** Follow `first`/`next` collection links, bounded by host and page count. */
function collectionUrl(value: unknown, domain: string, env: FederationEnv): string | null {
  const record = recordOf(value);
  const candidate = urlOf(value) ?? urlOf(record?.id) ?? urlOf(record?.href);
  if (!candidate || !sameHost(candidate, domain)) return null;
  if (!isPrivatePeerAllowed(env, candidate.hostname) && checkUrlForSsrf(candidate)) return null;
  return canonical(candidate);
}

async function readOutboxEntries(
  env: FederationEnv,
  domain: string,
  outboxUrl: string,
  maxPages: number,
): Promise<Record<string, unknown>[]> {
  const entries: Record<string, unknown>[] = [];
  let pageUrl: string | null = outboxUrl;
  for (let page = 0; page < maxPages && pageUrl; page += 1) {
    const collection = await fetchActivityPubJson(pageUrl, env, { timeoutMs: TIMEOUT_MS });
    if (!collection) break;
    const items = collection.orderedItems ?? collection.items;
    if (Array.isArray(items)) entries.push(...asRecords(items));
    if (entries.length >= MAX_COLLECTED_ENTRIES) break;
    // A collection may link to its first page instead of inlining the items.
    const next =
      page === 0 && !Array.isArray(items)
        ? collectionUrl(collection.first, domain, env)
        : collectionUrl(collection.next, domain, env);
    pageUrl = next;
  }
  return entries.slice(0, MAX_COLLECTED_ENTRIES);
}

/** Count Announce activities by object id: AP's closest reblog proxy. */
function countAnnounces(entries: readonly Record<string, unknown>[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.type !== 'Announce') continue;
    const objectUrl = urlOf(entry.object) ?? urlOf(recordOf(entry.object)?.id);
    if (!objectUrl) continue;
    counts.set(objectUrl.toString(), (counts.get(objectUrl.toString()) ?? 0) + 1);
  }
  return counts;
}

/** Turn public Notes from one actor's outbox into normalizeApNote inputs. */
export async function fetchOutboxStatuses(
  env: FederationEnv,
  actor: PoolActor,
  domain: string,
  maxPosts: number,
  engagement?: EngagementReader | null,
): Promise<OutboxResult> {
  const statuses: DiscoveredStatus[] = [];
  if (maxPosts <= 0) return { statuses, skipped: 0 };
  const document = await fetchActivityPubJson(actor.actorUrl, env, { sameOrigin: true, timeoutMs: TIMEOUT_MS });
  const documentId = urlOf(document?.id);
  if (documentId && canonical(documentId) !== canonical(new URL(actor.actorUrl))) {
    return { statuses, skipped: 0 };
  }
  const outboxUrl =
    collectionUrl(document?.outbox, domain, env) ??
    (() => {
      const fallback = urlOf(`${actor.actorUrl.replace(/\/$/, '')}/outbox`);
      return fallback && sameHost(fallback, domain) ? fallback.toString() : null;
    })();
  if (!outboxUrl) return { statuses, skipped: 0 };

  const entries = await readOutboxEntries(env, domain, outboxUrl, MAX_OUTBOX_PAGES);
  const announces = countAnnounces(entries);
  let skipped = 0;
  for (const entry of entries) {
    if (statuses.length >= maxPosts) break;
    const note = recordOf(entry.object) ?? entry;
    if (note.type !== 'Note') continue;
    if (note.reblog) {
      skipped++;
      continue;
    }
    const to = audienceEntries(note.to);
    const cc = audienceEntries(note.cc);
    const visibility = to.some(isPublicAddress) ? 'public' : cc.some(isPublicAddress) ? 'unlisted' : 'private';
    const attributedTo = urlOf(note.attributedTo);
    const objectId = urlOf(note.id)?.toString() ?? null;
    if (
      visibility !== 'public' ||
      (attributedTo && canonical(attributedTo) !== canonical(new URL(actor.actorUrl))) ||
      !objectId
    ) {
      skipped++;
      continue;
    }
    statuses.push({
      actor,
      status: {
        id: note.id,
        url: note.url ?? note.id,
        content: note.content,
        contentMap: note.contentMap,
        reblog: note.reblog,
        language: note.language,
        published: note.published,
        sensitive: note.sensitive === true,
        attributedTo: attributedTo?.toString() ?? actor.actorUrl,
        account: { url: actor.actorUrl, acct: actor.username },
        to: note.to,
        cc: note.cc,
        tags: note.tag,
        attachment: note.attachment,
        // Outbox Notes expose no like count; same-page Announces are the
        // baseline proxy until the Note's own collections are read below.
        favourites_count: 0,
        reblogs_count: objectId ? (announces.get(objectId) ?? 0) : 0,
      },
    });
  }
  if (engagement && statuses.length > 0) {
    // The reader owns the run-wide budget and concurrency cap; a failed Note
    // leaves the baseline counters and marks the entry so a refresh can keep
    // the previously stored values instead of overwriting them with zeroes.
    await Promise.all(
      statuses.map(async (status) => {
        const objectId = urlOf(status.status.id)?.toString() ?? urlOf(status.status.url)?.toString();
        if (!objectId) return;
        status.engagementAttempted = true;
        const counts = await engagement.read(objectId, domain);
        if (!counts) return;
        status.engagement = counts;
        // Inline Share totals already include the Announces seen in this
        // outbox; take the larger figure instead of counting boosts twice.
        status.status.favourites_count = counts.favourites;
        status.status.reblogs_count = Math.max(Number(status.status.reblogs_count ?? 0), counts.reblogs);
      }),
    );
  }
  return { statuses, skipped };
}
