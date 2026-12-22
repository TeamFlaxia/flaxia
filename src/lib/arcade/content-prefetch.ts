import { createWvfsGameUrl } from '../../../shared/wvfs-game-url.ts';
import type { Game } from '../../types/game.js';
import { isDataSaverEnabled } from '../settings.js';

// One warm per game revision per session; the browser cache keeps the result.
const warmed = new Map<string, number>();
const WARM_TTL_MS = 5 * 60 * 1000;
const MAX_WARMED = 96;
// Only the render-blocking head assets: the rest loads on demand.
const MAX_CRITICAL_ASSETS = 10;
const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_ASSET_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;

function schedule(run: () => void): void {
  const idle = (
    globalThis as {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    }
  ).requestIdleCallback;
  if (idle) idle(run, { timeout: 2000 });
  else setTimeout(run, 800);
}

/** Consume a response body up to `cap` bytes; returns the remaining budget. */
async function drainWithin(response: Response, cap: number): Promise<number> {
  if (!response.body) return cap;
  const reader = response.body.getReader();
  let used = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      used += value?.byteLength ?? 0;
      if (used > cap) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return cap - Math.min(used, cap);
}

async function warmAsset(url: string, cap: number, signal?: AbortSignal): Promise<number> {
  const response = await fetch(url, { credentials: 'omit', mode: 'cors', signal });
  if (!response.ok) return cap;
  const declared = Number(response.headers.get('Content-Length') ?? '');
  if (Number.isFinite(declared) && declared > cap) {
    await response.body?.cancel().catch(() => {});
    return cap;
  }
  return drainWithin(response, cap);
}

/**
 * Warm a game that is likely to be opened next: the entry document plus its
 * script/stylesheet head assets, within a small byte budget. The entry's
 * injected base href pins the archive revision in the path, so the warmed
 * responses stay valid in the browser cache until the game actually changes.
 *
 * Best effort only: speculative work must never surface an error, compete with
 * the active game when the user asked to save data, or outlive the Arcade page.
 */
export async function prefetchGameContent(game: Game, sandboxOrigin: string, signal?: AbortSignal): Promise<void> {
  if (game.type !== 'zip' || isDataSaverEnabled() || (typeof document !== 'undefined' && document.hidden)) return;
  const now = Date.now();
  const key = `${game.postId}:${game.payloadKey ?? ''}`;
  const last = warmed.get(key);
  if (last !== undefined && now - last < WARM_TTL_MS) return;
  if (warmed.size >= MAX_WARMED) warmed.clear();
  warmed.set(key, now);

  schedule(() => {
    void warm(game, sandboxOrigin, signal).catch(() => {});
  });
}

async function warm(game: Game, sandboxOrigin: string, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || (typeof document !== 'undefined' && document.hidden)) return;
  const url = createWvfsGameUrl(sandboxOrigin, game.postId);
  const response = await fetch(url, { credentials: 'omit', mode: 'cors', signal });
  if (!response.ok) return;
  const declared = Number(response.headers.get('Content-Length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_ENTRY_BYTES) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  const html = await response.text();
  if (html.length > MAX_ENTRY_BYTES || typeof DOMParser === 'undefined') return;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const baseHref = doc.querySelector('base')?.getAttribute('href');
  if (!baseHref) return;

  const base = new URL(baseHref, new URL(url).origin);
  const assets = new Set<string>();
  for (const element of doc.querySelectorAll('script[src], link[href]')) {
    const tag = element.tagName.toLowerCase();
    if (tag === 'link' && !/\bstylesheet\b/i.test(element.getAttribute('rel') ?? '')) continue;
    const raw = element.getAttribute(tag === 'script' ? 'src' : 'href');
    if (!raw) continue;
    try {
      const asset = new URL(raw, base);
      if (asset.origin === base.origin && asset.pathname.startsWith(base.pathname)) assets.add(asset.href);
    } catch {
      // Ignore malformed asset references.
    }
    if (assets.size >= MAX_CRITICAL_ASSETS) break;
  }

  let remaining = MAX_TOTAL_BYTES - html.length;
  for (const asset of assets) {
    if (remaining <= 0 || signal?.aborted || (typeof document !== 'undefined' && document.hidden)) return;
    remaining = await warmAsset(asset, Math.min(remaining, MAX_ASSET_BYTES), signal);
  }
}
