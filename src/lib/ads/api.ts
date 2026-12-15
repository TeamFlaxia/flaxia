// Client for the Flaxia Ads API served from ads.flaxia.app.
//
// The catalog is anonymous and carries no metrics. Reporting is aggregate only:
// the client posts impression/click totals for a creative and a day, and the
// ads service thresholds and noises. No user, session or interest data is ever
// part of a request.

import type { Ad } from '../../../shared/types/post.ts';

type AdsEnv = { VITE_ADS_API_ORIGIN?: string };

// `import.meta.env` is Vite-only; the node test runner evaluates this module
// with no env object, so read it through an optional property.
const viteEnv = (import.meta as unknown as { env?: AdsEnv }).env;

/** Ads API origin; configurable at build time, defaults to production. */
export const ADS_API_ORIGIN: string = viteEnv?.VITE_ADS_API_ORIGIN ?? 'https://ads.flaxia.app';

const CATALOG_TIMEOUT_MS = 4_000;
const REPORT_TIMEOUT_MS = 5_000;
const PAYLOAD_TYPES: ReadonlySet<string> = new Set(['zip', 'swf', 'gif', 'image']);
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type AdPayloadType = 'zip' | 'swf' | 'gif' | 'image';

/** One entry from `GET /v1/catalog`. */
export interface CatalogEntry {
  id: string;
  text: string;
  payloadType: AdPayloadType | null;
  thumbnailUrl: string | null;
  clickUrl: string | null;
}

/** Aggregate report row for `POST /v1/report`. Counts only, never identities. */
export interface AdReport {
  adId: string;
  day: string;
  impressions: number;
  clicks: number;
}

/** Whether `value` is an absolute http(s) URL safe to open. */
export function isHttpUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** Creative bytes for an ad id. */
export function adPayloadUrl(id: string): string {
  return `${ADS_API_ORIGIN}/v1/ads/${encodeURIComponent(id)}/payload`;
}

/** Map a catalog entry to the local `Ad` shape, dropping unsafe URLs. */
export function toAd(entry: CatalogEntry): Ad {
  return {
    id: entry.id,
    body_text: entry.text,
    payload_type: entry.payloadType ?? null,
    click_url: isHttpUrl(entry.clickUrl) ? entry.clickUrl : null,
    thumbnail_url: isHttpUrl(entry.thumbnailUrl) ? entry.thumbnailUrl : null,
  };
}

/** Local calendar day as `YYYY-MM-DD`, matching the report contract. */
export function localDay(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isCatalogEntry(value: unknown): value is CatalogEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  if (typeof entry.id !== 'string' || entry.id.length === 0) return false;
  if (typeof entry.text !== 'string') return false;

  const payloadType = entry.payloadType;
  if (payloadType !== undefined && payloadType !== null) {
    if (typeof payloadType !== 'string' || !PAYLOAD_TYPES.has(payloadType)) return false;
  }

  for (const key of ['thumbnailUrl', 'clickUrl'] as const) {
    const field = entry[key];
    if (field !== undefined && field !== null && typeof field !== 'string') return false;
  }

  return true;
}

/**
 * Fetch the ad catalog. Any failure (timeout, network, malformed body) resolves
 * to an empty list so a broken ads service never breaks the feed.
 */
export async function fetchAdCatalog(
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = CATALOG_TIMEOUT_MS,
): Promise<CatalogEntry[]> {
  try {
    const response = await fetchImpl(`${ADS_API_ORIGIN}/v1/catalog`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return [];
    const data = (await response.json()) as { ads?: unknown };
    if (!Array.isArray(data.ads)) return [];
    return data.ads.filter(isCatalogEntry);
  } catch {
    return [];
  }
}

/** Merge report rows by (adId, day) and drop empty or malformed rows. */
export function mergeReports(entries: readonly AdReport[]): AdReport[] {
  const merged = new Map<string, AdReport>();

  for (const entry of entries) {
    if (!entry.adId || !DAY_PATTERN.test(entry.day)) continue;
    const impressions = Math.max(0, Math.floor(entry.impressions));
    const clicks = Math.max(0, Math.floor(entry.clicks));
    if (impressions === 0 && clicks === 0) continue;

    const key = `${entry.adId}\u0000${entry.day}`;
    const existing = merged.get(key);
    if (existing) {
      existing.impressions += impressions;
      existing.clicks += clicks;
    } else {
      merged.set(key, { adId: entry.adId, day: entry.day, impressions, clicks });
    }
  }

  return [...merged.values()];
}

/**
 * Batch aggregate impression/click totals to `POST /v1/report`. Best-effort:
 * a failure is swallowed because reporting must never surface to the reader.
 */
export async function reportImpressions(
  entries: readonly AdReport[],
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = REPORT_TIMEOUT_MS,
): Promise<void> {
  const reports = mergeReports(entries);
  if (reports.length === 0) return;

  try {
    await fetchImpl(`${ADS_API_ORIGIN}/v1/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reports }),
      keepalive: true,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // Reporting is best-effort.
  }
}
