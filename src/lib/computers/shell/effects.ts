// SPDX-License-Identifier: AGPL-3.0-only
// Ported from unkernel's web/src/wmfx.ts (MIT, Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>).
// Flaxia Computers: the desktop windows' effects, framework-free. Transforms
// and opacity only, on the window's element (the Web Animations API, one
// composited layer). The geometry and the keyframes are pure and testable
// without a DOM; playEffect is the thin player.
// - minimize: the window flies into its tile, genie-like: by GENIE.at of the
//   way it is narrower than tall and over the tile, then it drops into the
//   tile (its shape scaled to fit the tile's face) and fades. Ease-in.
//   restore: the same path backwards, ease-out. No tile: a scale and fade in
//   place.
// - open: up from OPEN_FROM with a fade-in; close: down to CLOSE_TO with a
//   fade-out; flip: the box changed and a transform takes the new box from
//   where the old one was.
// - Timing: EFFECT_MS and EFFECT_EASE. A running effect interrupted by
//   another one goes on from where the window is drawn now, in the share of
//   the time its way back takes (MIN_MS at the least).
// - Off (everything instant): with prefers-reduced-motion, or without the Web
//   Animations API.

/** A rect in client (viewport) px. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type EffectKind = 'open' | 'close' | 'minimize' | 'restore' | 'flip';

/** Each effect's length (ms). */
export const EFFECT_MS: Record<EffectKind, number> = {
  minimize: 300,
  restore: 280,
  open: 170,
  close: 140,
  flip: 200,
};
/** The least an interrupted effect's way back takes (ms). */
export const MIN_MS = 80;
/** Each effect's curve: minimize eases in (it speeds into the tile), restore and the others ease out. */
export const EFFECT_EASE: Record<EffectKind, string> = {
  minimize: 'cubic-bezier(.4, 0, .7, .4)',
  restore: 'cubic-bezier(.3, .6, .6, 1)',
  open: 'cubic-bezier(.2, .8, .2, 1)',
  close: 'cubic-bezier(.4, 0, 1, 1)',
  flip: 'cubic-bezier(.2, .8, .2, 1)',
};
/** Open grows from this scale, close shrinks to it (around the window's centre); no tile: minimize shrinks to INPLACE. */
export const OPEN_FROM = 0.94;
export const CLOSE_TO = 0.94;
export const INPLACE = 0.7;
/**
 * The genie's middle, at `at` of the way (in eased progress): how far the
 * width, the height, the centre's x and the bottom edge have gone from the
 * window toward its end rect in the tile.
 */
export const GENIE = { at: 0.45, w: 0.62, h: 0.22, x: 0.72, bottom: 0.38 };

// ---- geometry: every effect draws the window's box E at some rect R ----------------
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export const scaled = (E: Rect, k: number): Rect => ({
  x: E.x + (E.w * (1 - k)) / 2,
  y: E.y + (E.h * (1 - k)) / 2,
  w: E.w * k,
  h: E.h * k,
});

/** E's shape scaled to fit in tile T, centred on it. */
export function into(E: Rect, T: Rect): Rect {
  const s = Math.min(T.w / E.w, T.h / E.h);
  return { x: T.x + T.w / 2 - (E.w * s) / 2, y: T.y + T.h / 2 - (E.h * s) / 2, w: E.w * s, h: E.h * s };
}

/** The genie's middle rect on the way from E into tile T (GENIE). */
export function genieMid(E: Rect, T: Rect): Rect {
  const end = into(E, T);
  const w = lerp(E.w, end.w, GENIE.w);
  const h = lerp(E.h, end.h, GENIE.h);
  const cx = lerp(E.x + E.w / 2, end.x + end.w / 2, GENIE.x);
  const bottom = lerp(E.y + E.h, end.y + end.h, GENIE.bottom);
  return { x: cx - w / 2, y: bottom - h, w, h };
}

/**
 * The transform that draws box E at rect R (both in client px), with the
 * transform's origin at E's top-left (transform-origin 0 0): a point (u, v)
 * from E's top-left is drawn at (E.x + tx + sx*u, E.y + ty + sy*v), so E's
 * corners land on R's when tx = R.x - E.x, ty = R.y - E.y, sx = R.w / E.w,
 * sy = R.h / E.h.
 */
export const mapTo = (E: Rect, R: Rect): string =>
  `translate(${R.x - E.x}px, ${R.y - E.y}px) scale(${R.w / E.w}, ${R.h / E.h})`;

/**
 * The window element's box without its transform, in client px: its layout
 * offset in the workspace (#workspace, its offset parent; transforms do not
 * move offsets) plus where the workspace is.
 */
export function boxOf(el: HTMLElement): Rect {
  const p = el.offsetParent as HTMLElement | null;
  if (!p) {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }
  const r = p.getBoundingClientRect();
  return {
    x: r.left + p.clientLeft + el.offsetLeft,
    y: r.top + p.clientTop + el.offsetTop,
    w: el.offsetWidth,
    h: el.offsetHeight,
  };
}

/** A geometry in the workspace (x, y, w, h) in client px, where the element's workspace is now. */
export function clientOf(el: HTMLElement, g: Rect): Rect {
  const p = el.offsetParent as HTMLElement | null;
  const r = p?.getBoundingClientRect();
  return {
    x: (r?.left ?? 0) + (p?.clientLeft ?? 0) + g.x,
    y: (r?.top ?? 0) + (p?.clientTop ?? 0) + g.y,
    w: g.w,
    h: g.h,
  };
}

// ---- keyframes ---------------------------------------------------------------------
export interface EffectFrameOptions {
  /** The old box, for a flip. */
  from?: Rect;
  /** The tile a minimize flies into or a restore flies out of. */
  tile?: Rect | null;
  /** Where the element is drawn now (an interrupted effect's computed transform and opacity). */
  start?: Keyframe | null;
  /** The share of the effect's time left: it multiplies the duration in playEffect. */
  share?: number;
}

/** The keyframes that draw box `box` through effect `kind` (the source's frames, offsets included). */
export function effectFrames(kind: EffectKind, box: Rect, opts: EffectFrameOptions = {}): Keyframe[] {
  const E = box;
  const start = opts.start ?? null;
  const tile = opts.tile ?? null;
  const rest: Keyframe = { transform: 'none', opacity: 1 };
  switch (kind) {
    case 'open':
      return [start ?? { transform: mapTo(E, scaled(E, OPEN_FROM)), opacity: 0 }, rest];
    case 'close':
      return [start ?? rest, { transform: mapTo(E, scaled(E, CLOSE_TO)), opacity: 0 }];
    case 'minimize': {
      const end: Keyframe = { transform: mapTo(E, tile ? into(E, tile) : scaled(E, INPLACE)), opacity: 0 };
      if (start || !tile) return [start ?? rest, end];
      return [
        { ...rest, offset: 0 },
        { transform: mapTo(E, genieMid(E, tile)), offset: GENIE.at },
        { opacity: 1, offset: 0.5 },
        { ...end, offset: 1 },
      ];
    }
    case 'restore': {
      const from: Keyframe = { transform: mapTo(E, tile ? into(E, tile) : scaled(E, INPLACE)), opacity: 0 };
      if (start || !tile) return [start ?? from, rest];
      return [
        { ...from, offset: 0 },
        { opacity: 1, offset: 0.4 },
        { transform: mapTo(E, genieMid(E, tile)), offset: 1 - GENIE.at },
        { ...rest, offset: 1 },
      ];
    }
    case 'flip': {
      // From the old box (its layout rect: a running effect's start would be relative to the old box, not this one).
      const from = opts.from;
      const opacity = start?.opacity ?? 1;
      return [{ transform: from ? mapTo(E, from) : 'none', opacity }, rest];
    }
  }
}

// ---- running effects ---------------------------------------------------------------
interface Run {
  kind: EffectKind;
  anim: Animation;
}
const runs = new WeakMap<HTMLElement, Run>();
/** The effect that undoes each one: an interrupted effect's way back takes the share of the time it had gone. */
const OPPOSITE: Partial<Record<EffectKind, EffectKind>> = {
  minimize: 'restore',
  restore: 'minimize',
  open: 'close',
  close: 'open',
};

function progress(a: Animation): number {
  const d = Number(a.effect?.getTiming().duration);
  const t = Number(a.currentTime);
  return d > 0 && Number.isFinite(t) ? Math.min(1, Math.max(0, t / d)) : 1;
}

function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Whether effects can run: the Web Animations API exists and the user did not ask for reduced motion. */
function motion(): boolean {
  return typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function' && !reducedMotion();
}

export interface PlayOptions {
  /** The old box, for a flip. */
  from?: Rect;
  /** The tile a minimize flies into or a restore flies out of. */
  tile?: Rect | null;
  /** The share of the effect's time left; defaults to the interrupted opposite effect's progress, else 1. */
  share?: number;
}

/**
 * Play effect `kind` on the window's element, from where it is drawn now when
 * another effect runs. Null when none started (effects are off, or the
 * element has no box): it is drawn as it rests.
 */
export function playEffect(el: HTMLElement, kind: EffectKind, opts: PlayOptions = {}): Animation | null {
  if (!motion()) return null;
  const E0 = boxOf(el);
  if (!E0.w || !E0.h) return null;

  // From where it is drawn now (an interrupted effect), else from its rest state.
  let start: Keyframe | null = null;
  let share = opts.share;
  const cur = runs.get(el);
  if (cur) {
    const cs = getComputedStyle(el);
    start = { transform: cs.transform, opacity: cs.opacity };
    if (share === undefined && OPPOSITE[cur.kind] === kind) share = progress(cur.anim);
    runs.delete(el);
    cur.anim.cancel();
  }
  share ??= 1;

  el.dataset.fx = kind === 'minimize' || kind === 'close' ? 'out' : 'in';
  el.style.transformOrigin = '0 0';
  el.style.willChange = 'transform, opacity';
  const anim = el.animate(effectFrames(kind, E0, { from: opts.from, tile: opts.tile, start, share }), {
    duration: Math.max(MIN_MS, EFFECT_MS[kind] * share),
    easing: EFFECT_EASE[kind],
    fill: 'both',
  });
  runs.set(el, { kind, anim });
  anim.addEventListener('finish', () => {
    if (runs.get(el)?.anim !== anim) return;
    runs.delete(el);
    delete el.dataset.fx;
    el.style.removeProperty('transform-origin');
    el.style.removeProperty('will-change');
    anim.cancel();
  });
  return anim;
}

/** The window's box changed (a maximize or restore): draw it from the old rect with a FLIP. */
export function animateFlip(el: HTMLElement, from: Rect): Animation | null {
  return playEffect(el, 'flip', { from });
}
