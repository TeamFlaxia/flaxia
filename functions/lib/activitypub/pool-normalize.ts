import { freshnessBoost } from '../scoring.ts';
import { parseRemoteAttachments, type RemoteAttachment } from './attachments.ts';
import { audienceEntries, isPublicAddress } from './context.ts';
import { remotePostText } from './text.ts';

export type PoolMetrics = {
  favourites: number;
  reblogs: number;
  score: number;
  /** Detected language from AP `contentMap`, `language` or script heuristics. */
  language?: string | null;
};

export type NormalizedApNote = {
  post: Record<string, unknown>;
  metrics: PoolMetrics;
  /** Parsed remote media URLs; the caller persists them as post_attachments rows. */
  attachments: RemoteAttachment[];
};

const LANGUAGE_RE = /^[a-z]{2,3}(?:-[a-z]{2,4})?$/;
/** Kana or Kanji without any language metadata still identifies Japanese. */
const JAPANESE_SCRIPT_RE = /\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Han}/u;

/** Accept BCP-47-like tags (ja, ja-JP, en-GB) and reject anything else. */
export function detectedLanguage(value: unknown): string | null {
  const raw = firstString(value)?.trim().toLowerCase().replace('_', '-');
  return raw && LANGUAGE_RE.test(raw) ? raw : null;
}

/** Script fallback used only when the Note carries no language metadata. */
export function languageFromScript(text: string): string | null {
  return JAPANESE_SCRIPT_RE.test(text) ? 'ja' : null;
}

/**
 * Pick a language from an AP `contentMap`. The preferred language wins;
 * otherwise the first declared key wins. Accepts plain and regional keys.
 */
export function selectContentMap(
  map: Record<string, unknown> | null,
  preferred: string,
): { content: string | null; language: string | null } {
  if (!map) return { content: null, language: null };
  const wanted = detectedLanguage(preferred)?.split('-')[0] ?? 'ja';
  const keys = Object.keys(map).filter((key) => detectedLanguage(key));
  const key = keys.find((candidate) => candidate.split('-')[0] === wanted) ?? keys[0];
  if (!key) return { content: null, language: null };
  return { content: firstString(map[key]), language: detectedLanguage(key) };
}

export type PoolActorInfo = {
  actorUrl: string;
  domain: string;
  username?: string;
  displayName?: string | null;
  iconUrl?: string | null;
};
const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;
const safeCount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
export function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
export function asRecords(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  const records: Record<string, unknown>[] = [];
  for (const entry of value) {
    const record = recordOf(entry);
    if (record) records.push(record);
  }
  return records;
}
export function urlOf(value: unknown): URL | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}
export const canonical = (u: URL): string => new URL(u.toString().split('#')[0]).toString().replace(/\/$/, '');
export const sameHost = (url: URL, domain: string): boolean =>
  url.hostname.toLowerCase().replace(/\.$/, '') === domain.split(':')[0].toLowerCase().replace(/\.$/, '');
export function firstString(...values: unknown[]): string | null {
  for (const value of values) if (typeof value === 'string' && value) return value;
  return null;
}
const randomPostId = (): string => crypto.randomUUID().replaceAll('-', '').slice(0, 10);
/**
 * Freshness reuses the local ranking boost; popularity comes from counters
 * observed in the federated graph (Announce activities and likes on our own
 * posts). Flaxia-specific "fresh"/"reload" counters are not exposed by AP,
 * so a term based on them would always score zero and mislead the ranking.
 */
export function computePoolScore(params: { favourites: number; reblogs: number; createdAt: string }): number {
  return (
    1.0 * Math.log1p(safeCount(params.favourites)) +
    2.0 * Math.log1p(safeCount(params.reblogs)) +
    1.5 * freshnessBoost(params.createdAt)
  );
}
/** Recompute at refresh time so the freshness term decays with the clock. */
export function currentScore(metrics: PoolMetrics, createdAt: string): number {
  return computePoolScore({ favourites: metrics.favourites, reblogs: metrics.reblogs, createdAt });
}

/**
 * Normalize an ActivityPub Note (or a legacy Mastodon REST status) into a
 * plain-text remote post, its pool metrics and its attachment entries.
 * Only Public Notes are accepted: unlisted/private Notes, boosts and anything
 * attributed to a different actor are rejected.
 */
export function normalizeApNote(
  status: Record<string, unknown>,
  actor: PoolActorInfo,
  baseUrl: string,
  preferredLanguage = 'ja',
): NormalizedApNote | null {
  if (!recordOf(status) || status.type === 'Announce' || (status.reblog !== undefined && status.reblog !== null)) {
    return null;
  }
  const actorUrl = urlOf(actor.actorUrl);
  const accountUrl = urlOf(recordOf(status.account)?.url);
  const attributedTo = urlOf(status.attributedTo);
  if (!actorUrl || !sameHost(actorUrl, actor.domain)) return null;
  // At least one attribution must be present and name the resolved actor.
  if (!accountUrl && !attributedTo) return null;
  if (accountUrl && canonical(accountUrl) !== canonical(actorUrl)) return null;
  if (attributedTo && canonical(attributedTo) !== canonical(actorUrl)) return null;

  let visibility: string;
  if (typeof status.visibility === 'string') {
    visibility = status.visibility.toLowerCase();
  } else {
    // `cc`-only PUBLIC is an unlisted Note: it must not enter public discovery.
    visibility = audienceEntries(status.to).some(isPublicAddress)
      ? 'public'
      : audienceEntries(status.cc).some(isPublicAddress)
        ? 'unlisted'
        : 'private';
  }
  // Unlisted posts reach followers and mentions, not public timelines.
  if (visibility !== 'public') return null;

  const numericId = typeof status.id === 'string' && /^\d{1,20}$/.test(status.id) ? status.id : null;
  const declaredId = urlOf(status.uri);
  const objectId =
    urlOf(status.id) ??
    (declaredId && sameHost(declaredId, actor.domain) ? declaredId : null) ??
    (numericId ? urlOf(`${canonical(actorUrl)}/statuses/${numericId}`) : null) ??
    urlOf(status.url);
  if (!objectId || !sameHost(objectId, actor.domain)) return null;
  try {
    if (new URL(baseUrl).origin === objectId.origin) return null;
  } catch {}
  // Preserve main's contentMap language selection while keeping remote text in
  // full (bounded only by the remote ingest cap, not the local 200-char limit).
  const selected = selectContentMap(recordOf(status.contentMap), preferredLanguage);
  const rawContent = selected.content ?? firstString(status.content, status.text) ?? '';
  const text = remotePostText(rawContent);
  const createdAt = firstString(status.created_at, status.published);
  const timestamp = createdAt ? new Date(createdAt).getTime() : Number.NaN;
  if (!text || !createdAt || !Number.isFinite(timestamp) || timestamp > Date.now() + MAX_CLOCK_SKEW_MS) return null;
  const hashtags: string[] = [];
  for (const tag of asRecords(status.tags)) {
    const name = firstString(tag.name)?.replace(/^#/, '').trim().slice(0, 50);
    if (name && !hashtags.includes(name)) hashtags.push(name);
  }
  // AP Notes expose no like count; Announce activities are counted by the
  // collector into `reblogs_count`. Legacy REST counters still work.
  const favourites = safeCount(status.favourites_count ?? status.favourites);
  const reblogs = safeCount(status.reblogs_count ?? status.reblogs ?? status.announces);
  const language = selected.language ?? detectedLanguage(status.language) ?? languageFromScript(text);
  // Mastodon REST exposes `media_attachments`; AP outbox Notes use `attachment`.
  // Both must survive normalization or the pool stores attachment-less posts.
  const attachments = parseRemoteAttachments(status);
  return {
    post: {
      id: randomPostId(),
      user_id: '',
      username: actor.username?.trim() || `${actorUrl.pathname.split('/').filter(Boolean).pop()}@${actor.domain}`,
      text,
      hashtags: JSON.stringify(hashtags),
      status: 'published',
      hidden: status.sensitive === true ? 1 : 0,
      actor_id: canonical(actorUrl),
      ap_object_id: objectId.toString(),
      visibility: 'public',
      created_at: createdAt,
    },
    metrics: {
      favourites,
      reblogs,
      score: computePoolScore({ favourites, reblogs, createdAt }),
      language,
    },
    attachments,
  };
}

/** Backwards-compatible name for callers that still use the Mastodon term. */
export const normalizeMastodonStatus = normalizeApNote;
