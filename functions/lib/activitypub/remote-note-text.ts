/**
 * Server-side hydration of long Fediverse posts.
 *
 * Only the 200-character preview lives in `posts.text`. When a feed, thread or
 * remote profile returns a remote Note, this helper fetches the object through
 * the same SSRF-guarded federation fetcher used everywhere else, sanitizes its
 * HTML body and puts the full text on the *response object only*. It never
 * writes to D1 or KV, and a failed/blocked fetch leaves the preview untouched.
 *
 * The work is deliberately bounded: no more than a handful of objects per
 * request, three at a time, with both a per-object timeout and a total budget
 * so a slow instance cannot hold up an SSR response. Posts that miss the budget
 * keep their preview and the browser fallback can still fetch them on expand.
 */

import { REMOTE_TEXT_PREVIEW_LENGTH } from '../../../shared/post-text.ts';
import { type FederationEnv, fetchActivityPubJson } from './fetch.ts';
import { remoteNoteText } from './text.ts';

/** Per-object timeout, matching the browser fallback. */
export const REMOTE_TEXT_FETCH_TIMEOUT_MS = 4_000;
/** Keep a busy feed from opening an unbounded number of cross-origin requests. */
export const MAX_CONCURRENT_REMOTE_TEXT_FETCHES = 3;
/** Whole-response budget: a slow peer must not stall a first paint. */
export const REMOTE_TEXT_RESPONSE_BUDGET_MS = 1_200;
/** Hydrate the cards a reader is likely to see, not an entire deep page. */
export const MAX_HYDRATED_POSTS_PER_REQUEST = 8;

/** The response shape needed to hydrate one post. */
export interface RemoteTextPost {
  actor_id?: string | null;
  ap_object_id?: string | null;
  text: string;
  /** Set only when `text` is the full, sanitized Note body. */
  remote_text_complete?: boolean;
}

export interface HydrateRemoteTextOptions {
  /** An outer abort signal (e.g. the incoming request being cancelled). */
  signal?: AbortSignal;
  /** Override the total budget; used by tests. */
  budgetMs?: number;
  /** Override the per-response post cap; used by tests. */
  maxPosts?: number;
}

/** Accept only absolute http(s) object URLs; the SSRF guard validates the host. */
function objectUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Replace the stored preview with the full Note body on the given response
 * objects. Local posts, short posts, posts without an object URL and any
 * failure are left exactly as they were. Results are never cached or stored.
 */
export async function hydrateRemotePostTexts<T extends RemoteTextPost>(
  posts: T[],
  env: FederationEnv | null | undefined,
  options: HydrateRemoteTextOptions = {},
): Promise<void> {
  if (!env || posts.length === 0) return;

  const maxPosts = options.maxPosts ?? MAX_HYDRATED_POSTS_PER_REQUEST;
  const candidates: Array<{ post: T; url: string }> = [];
  for (const post of posts) {
    if (candidates.length >= maxPosts) break;
    // A local post has no actor; a post that is already complete must not be
    // fetched again when the same object appears in another response.
    if (!post.actor_id || post.remote_text_complete) continue;
    if (typeof post.text !== 'string' || post.text.length < REMOTE_TEXT_PREVIEW_LENGTH) continue;
    const url = objectUrl(post.ap_object_id);
    if (url) candidates.push({ post, url });
  }
  if (candidates.length === 0) return;

  const budget = AbortSignal.timeout(options.budgetMs ?? REMOTE_TEXT_RESPONSE_BUDGET_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, budget]) : budget;

  /** One promise per object URL, so two posts sharing a Note fetch it once. */
  const byUrl = new Map<string, Promise<string | null>>();
  let active = 0;
  const waiting: Array<() => void> = [];

  const acquire = async (): Promise<boolean> => {
    while (active >= MAX_CONCURRENT_REMOTE_TEXT_FETCHES) {
      if (signal.aborted) return false;
      await new Promise<void>((resolve) => waiting.push(resolve));
      if (signal.aborted) return false;
    }
    active++;
    return true;
  };

  const fetchOnce = async (url: string): Promise<string | null> => {
    if (!(await acquire())) return null;
    try {
      if (signal.aborted) return null;
      const note = await fetchActivityPubJson(url, env, {
        timeoutMs: REMOTE_TEXT_FETCH_TIMEOUT_MS,
        signal,
        headers: { Accept: 'application/activity+json, application/ld+json' },
      });
      return note ? remoteNoteText(note) : null;
    } catch {
      // Network/CORS/JSON/HTML failures are expected: keep the preview.
      return null;
    } finally {
      active--;
      waiting.shift()?.();
    }
  };

  await Promise.all(
    candidates.map(async ({ post, url }) => {
      let pending = byUrl.get(url);
      if (!pending) {
        pending = fetchOnce(url);
        byUrl.set(url, pending);
      }
      const text = await pending;
      if (text && !signal.aborted) {
        post.text = text;
        post.remote_text_complete = true;
      }
    }),
  );
}
