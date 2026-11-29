/**
 * Browser-only enrichment for long Fediverse posts.
 *
 * Only the 200-character preview is stored in `posts.text`. When the API could
 * hydrate the Note server-side it sends `remote_text_complete`; this module is
 * then skipped entirely. It remains as a fallback for endpoints that do not
 * expose `ap_object_id`/the flag. Nothing here writes to any store, and a
 * failed/blocked fetch simply leaves the stored preview on screen.
 */

import { htmlToText, MAX_REMOTE_POST_TEXT_LENGTH } from '../../../functions/lib/activitypub/text.ts';
import { REMOTE_TEXT_PREVIEW_LENGTH } from '../../../shared/post-text.ts';

/** Keep a busy feed from opening an unbounded number of cross-origin requests. */
const MAX_CONCURRENT_FETCHES = 3;
const FETCH_TIMEOUT_MS = 4_000;

type Pending = Promise<string | null>;

/** One fetch per post id and per object URL, shared by all mounted cards. */
const byPost = new Map<string, Pending>();
const byUrl = new Map<string, Pending>();
let activeFetches = 0;
const waiting: Array<() => void> = [];

/** True when the stored text is the preview and the post has a Note to fetch. */
export function canFetchRemoteText(
  postId: string | undefined,
  objectUrl: string | null | undefined,
  text: string,
  remoteTextComplete?: boolean,
): boolean {
  // The API already supplied the full body: never make a second request.
  if (remoteTextComplete) return false;
  return Boolean(postId && safeObjectUrl(objectUrl) && text.length >= REMOTE_TEXT_PREVIEW_LENGTH);
}

/** Accept only absolute http(s) object URLs; never call our own API here. */
function safeObjectUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

async function withFetchSlot<T>(job: () => Promise<T>): Promise<T> {
  if (activeFetches >= MAX_CONCURRENT_FETCHES) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  activeFetches++;
  try {
    return await job();
  } finally {
    activeFetches--;
    waiting.shift()?.();
  }
}

function forget(postId: string, url: string, promise: Pending): void {
  if (byPost.get(postId) === promise) byPost.delete(postId);
  if (byUrl.get(url) === promise) byUrl.delete(url);
}

/**
 * Fetch and sanitize a remote Note once per post/object. Failures (including
 * CORS, 404, timeouts and aborts) resolve to null; the caller keeps its text.
 */
export function loadRemotePostText(postId: string, objectUrl: string, externalSignal?: AbortSignal): Pending {
  const url = safeObjectUrl(objectUrl);
  if (!url) return Promise.resolve(null);
  const existing = byPost.get(postId) ?? byUrl.get(url);
  if (existing) return existing;

  const promise = withFetchSlot(async () => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    externalSignal?.addEventListener('abort', abort, { once: true });
    if (externalSignal?.aborted) controller.abort();
    const timer = setTimeout(abort, FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/activity+json, application/ld+json' },
        credentials: 'omit',
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const note = (await response.json()) as Record<string, unknown>;
      const map = note.contentMap;
      const contentMap =
        map && typeof map === 'object' && !Array.isArray(map) ? (map as Record<string, unknown>) : null;
      const content = contentMap
        ? Object.values(contentMap).find((value): value is string => typeof value === 'string' && value.length > 0)
        : null;
      const html = typeof note.content === 'string' && note.content ? note.content : content;
      if (!html) return null;
      const text = htmlToText(html).slice(0, MAX_REMOTE_POST_TEXT_LENGTH);
      return text.length > REMOTE_TEXT_PREVIEW_LENGTH ? text : null;
    } catch {
      // CORS/network/JSON failures are expected for cross-origin Notes.
      return null;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', abort);
    }
  }).then((text) => {
    if (!text) forget(postId, url, promise);
    return text;
  });

  byPost.set(postId, promise);
  byUrl.set(url, promise);
  return promise;
}
