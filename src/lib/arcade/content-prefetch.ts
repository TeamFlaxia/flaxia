import { createWvfsGameUrl } from '../../../shared/wvfs-game-url.ts';
import type { Game } from '../../types/game.js';
import { isDataSaverEnabled } from '../settings.js';

// One warm per game revision per session; the browser cache keeps the result.
const warmed = new Set<string>();
const MAX_WARMED = 96;
// Only the render-blocking head assets: the rest loads on demand.
const MAX_CRITICAL_ASSETS = 10;

/**
 * Warm a game that is likely to be opened next: the entry document plus its
 * script/stylesheet head assets. The entry's injected base href pins the
 * archive revision (`?v=<etag>`), so the warmed responses stay valid in the
 * browser cache until the game actually changes.
 *
 * Best effort only: speculative work must never surface an error or compete
 * with the active game when the user asked to save data.
 */
export async function prefetchGameContent(game: Game, sandboxOrigin: string): Promise<void> {
  if (game.type !== 'zip' || isDataSaverEnabled()) return;
  const key = `${game.postId}:${game.payloadKey ?? ''}`;
  if (warmed.has(key)) return;
  if (warmed.size >= MAX_WARMED) warmed.clear();
  warmed.add(key);

  const url = createWvfsGameUrl(sandboxOrigin, game.postId);
  const response = await fetch(url, { credentials: 'omit', mode: 'cors' });
  if (!response.ok) return;
  const html = await response.text();
  if (typeof DOMParser === 'undefined') return;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const baseHref = doc.querySelector('base')?.getAttribute('href');
  if (!baseHref) return;

  const origin = new URL(url).origin;
  const base = new URL(baseHref, origin);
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
  await Promise.allSettled([...assets].map((asset) => fetch(asset, { credentials: 'omit', mode: 'cors' })));
}
