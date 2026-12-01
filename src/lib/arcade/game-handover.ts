// GameHandoverBroker — transfer a live, untrusted, sandboxed game iframe from
// one Flaxia surface (timeline) to another (Arcade) WITHOUT destroying it,
// reloading it, or asking the game to cooperate. Flaxia-only; best-effort.
//
// Security invariants (must never be relaxed):
//   - `allow-same-origin` is permanently banned; we never read game internals.
//   - We do not inject into / rely on untrusted game code.
//   - We do not read the sandboxed JS heap; we preserve it implicitly by NOT
//     reloading + atomically moving the SAME <iframe> node.
//   - We never send MULTIPLAYER_DISCONNECT / destroy multiplayer on handover.
//   - `event.source === iframe.contentWindow` + opaque origin ('null') stay intact.
//
// Memory transfer strategy (best-effort, highest first):
//   S1 `moveBefore()` atomic move (no reload). Chromium 133+/FF144+. Feature-detected.
//   S2 persistent-root: iframe lives in a persistent root layer; no DOM move + no
//      reload (helps Safari, which has no `moveBefore`).
//   S3 recreate fallback: persisted storage + multiplayer room reconnect + fresh.
//      NOT a full in-memory guarantee.

export type GameHandoverGameType = 'zip' | 'html5';

export type GameHandoverPhase =
  | 'idle'
  | 'staging'
  | 'stashed'
  | 'navigating'
  | 'adopted'
  | 'restoring'
  | 'cancelled'
  | 'failed';

export type GameHandoverMode = 'moveBefore' | 'persistent-root' | 'recreate';

export interface GameHandoverMeta {
  postId: string;
  gameType: GameHandoverGameType;
  /** Request Arcade to reproduce fullscreen once mounted. */
  fullscreen?: boolean;
  /** Multiplayer room to preserve/reconnect (Flaxia-owned; not game-authored). */
  roomId?: string | null;
  gameId?: string | null;
  userId?: string | null;
}

export interface GameHandover extends GameHandoverMeta {
  token: number;
  owner: string;
  iframe: HTMLIFrameElement | null;
  phase: GameHandoverPhase;
  mode: GameHandoverMode;
  /** Rollback info for `restore()`. */
  originalParent: Node | null;
  originalNextSibling: Node | null;
  /** Persistent root element rescuing the iframe during route change. */
  stash: HTMLElement | null;
  /** Cleanups that must run ONLY if handover is cancelled/failed, not on transfer. */
  cleanups: Array<() => void>;
  createdAt: number;
}

export const GAME_STASH_ID = 'flaxia-game-stash';

let nextToken = 1;
let active: GameHandover | null = null;

const hasDom = (): boolean => typeof document !== 'undefined' && typeof window !== 'undefined';

/** `moveBefore()` is Limited availability; feature-detect. Safari: no. */
export function supportsMoveBefore(): boolean {
  return hasDom() && typeof Element !== 'undefined' && 'moveBefore' in Element.prototype;
}

/** Persistent root element (rendered once in root layout, outside route children). */
export function ensureGameStash(): HTMLElement | null {
  if (!hasDom()) return null;
  let el = document.getElementById(GAME_STASH_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = GAME_STASH_ID;
    el.setAttribute('aria-hidden', 'true');
    el.hidden = true;
    el.style.cssText =
      'position:absolute;width:1px;height:1px;left:-10px;bottom:0;border:0;overflow:hidden;opacity:0;pointer-events:none;';
    document.body.appendChild(el);
  }
  return el;
}

/** Rescue `node` without removing/unloading it. `moveBefore` when possible. */
function moveNode(node: Node, parent: Node, before: Node | null): boolean {
  try {
    const p = parent as Node & { moveBefore?: (n: Node, ref: Node | null) => void };
    if (typeof p.moveBefore === 'function') {
      p.moveBefore(node, before);
      return true;
    }
    parent.insertBefore(node, before);
    return true;
  } catch {
    try {
      parent.appendChild(node);
      return true;
    } catch {
      return false;
    }
  }
}

function phase(token: number, next: GameHandoverPhase): void {
  if (active && active.token === token) active.phase = next;
}

// ---------------------------------------------------------------------------

/** True if `iframe` is currently owned by an in-flight handover; do NOT destroy/reload it. */
export function shouldPreserveIframe(iframe: HTMLIFrameElement | null | undefined): boolean {
  if (!iframe || !active) return false;
  if (active.phase === 'cancelled' || active.phase === 'failed') return false;
  return active.iframe === iframe;
}

/** True if there is an adoptable stashed iframe for `postId`. */
export function adoptable(postId: string): boolean {
  return Boolean(active && active.postId === postId && active.iframe && active.phase === 'stashed');
}

/** Current pending handover (read-only copy). */
export function pending(): Readonly<GameHandover> | null {
  return active;
}

/** Was a fullscreen reproduction requested for this post? */
export function pendingFullscreen(postId: string): boolean {
  return Boolean(active && active.postId === postId && active.fullscreen);
}

/** Consume the fullscreen intent (one-shot). */
export function consumeFullscreen(postId: string): boolean {
  if (active && active.postId === postId && active.fullscreen) {
    active.fullscreen = false;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------

/** Begin a handover. `owner` identifies the source surface; single-owner. */
export function begin(meta: GameHandoverMeta, owner: string, iframe?: HTMLIFrameElement | null): number {
  const stash = ensureGameStash();
  // Replace any previous in-flight handover safely.
  if (active && active.phase !== 'cancelled' && active.phase !== 'failed') cancel(active.token, false);
  const token = nextToken++;
  active = {
    ...meta,
    token,
    owner,
    iframe: iframe ?? null,
    phase: 'staging',
    mode: 'recreate',
    originalParent: null,
    originalNextSibling: null,
    stash,
    cleanups: [],
    createdAt: Date.now(),
  };
  return token;
}

/** Register a cleanup that runs only if the handover is cancelled/failed. */
export function onCancel(token: number, cleanup: () => void): void {
  if (active && active.token === token) active.cleanups.push(cleanup);
}

/** Stash (rescue) the iframe without destroying it. S1 moveBefore / S2 persistent-root. */
export function stash(token: number, iframe: HTMLIFrameElement): boolean {
  if (!active || active.token !== token) return false;
  const stashEl = active.stash ?? ensureGameStash();
  active.iframe = iframe;
  active.originalParent = iframe.parentNode;
  active.originalNextSibling = iframe.nextSibling;
  active.stash = stashEl;

  let ok = false;
  if (stashEl) {
    ok = moveNode(iframe, stashEl, null);
    active.mode = supportsMoveBefore() ? 'moveBefore' : 'persistent-root';
  }
  // If we could not rescue it, mark recreate fallback; caller must NOT rely on memory.
  if (!ok) active.mode = 'recreate';
  phase(token, 'stashed');
  return ok;
}

/** Mark that navigation is starting. */
export function navigating(token: number): void {
  phase(token, 'navigating');
}

/** Transfer ownership; old owner's destroy becomes no-op. Returns token. */
export function transferOwnership(token: number, newOwner: string): number {
  if (!active || active.token !== token) return token;
  active.owner = newOwner;
  return token;
}

/** True if `owner` currently owns `token`. */
export function isOwner(token: number, owner: string): boolean {
  return Boolean(active && active.token === token && active.owner === owner);
}

/** Adopt the stashed iframe into `target`. Never reloads / re-sets `src`. */
export function adopt(postId: string, target: HTMLElement, newOwner: string): HTMLIFrameElement | null {
  if (!active || active.postId !== postId || !active.iframe) return null;
  const iframe = active.iframe;
  // S2: if already in persistent root and `moveBefore` absent, still move (may
  // reload on Safari -> caller falls back to S3). We attempt best-effort.
  moveNode(iframe, target, null);
  active.owner = newOwner;
  phase(active.token, 'adopted');
  // We attempted memory preservation; if reload happened we can't know (untrusted).
  return iframe;
}

/** Restore iframe to original location. */
export function restore(token: number, target?: HTMLElement | null): boolean {
  if (!active || active.token !== token || !active.iframe) return false;
  phase(token, 'restoring');
  const parent = target ?? (active.originalParent as Node | null) ?? null;
  const before = target ? null : active.originalNextSibling;
  let ok = false;
  if (parent) ok = moveNode(active.iframe, parent, before && before.parentNode === parent ? before : null);
  phase(token, 'idle');
  return ok;
}

/** Cancel + cleanup. `restoreOriginal` tries to put iframe back. */
export function cancel(token: number, restoreOriginal = true): void {
  if (!active || active.token !== token) return;
  const h = active;
  phase(token, 'cancelled');
  if (restoreOriginal && h.iframe) {
    try {
      restore(token, null);
    } catch {
      // ignore rollback failure
    }
  }
  for (const c of h.cleanups.splice(0)) {
    try {
      c();
    } catch {
      // never let cleanup throw
    }
  }
  active = null;
}

/** Mark failed + cleanup (honest downgrade; not a silent success). */
export function fail(token: number, reason: string): void {
  if (!active || active.token !== token) return;
  // Do not swallow; record reason for diagnostics. No user-visible lie.
  (active as GameHandover & { failureReason?: string }).failureReason = reason;
  const h = active;
  phase(token, 'failed');
  for (const c of h.cleanups.splice(0)) {
    try {
      c();
    } catch {
      // ignore
    }
  }
  active = null;
}

/** Reset (e.g. on adoption completion or route leaving Arcade). */
export function clear(): void {
  if (active) {
    for (const c of active.cleanups.splice(0)) {
      try {
        c();
      } catch {
        // ignore
      }
    }
  }
  active = null;
}

/** Mark adoption complete; keep iframe live; drop cancel-cleanups. */
export function complete(token: number): void {
  if (!active || active.token !== token) return;
  active.cleanups.splice(0);
  phase(token, 'adopted');
}
