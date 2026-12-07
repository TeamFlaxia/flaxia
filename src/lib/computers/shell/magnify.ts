// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Flaxia
//
// Flaxia Computers: the Dock's macOS-style magnification.
// Adapted from unkernel's Dock (MIT, Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>):
// the cosine falloff around the pointer, and the left-to-right offsets that
// move the other items aside so a growing tile overlaps nothing.
//
// The math is pure and unit-tested (tests/computers-shell-magnify.test.ts);
// attachMagnify() is the DOM glue: it writes the custom properties the Dock's
// stylesheet animates (--mx per item, --m per tile, --grow-l/--grow-r on the pill).

/** The scale a tile under the pointer reaches. */
export const MAG_MAX = 1.3;
/** How far magnification reaches, in tile widths (plus the gap). */
export const MAG_REACH = 2.5;

/** A Dock item's layout box (px, untransformed), in strip order. */
export interface MagnifyItem {
  left: number;
  width: number;
  /** A tile that may grow (not a separator, not a dimmed tile). */
  tile?: boolean;
}

/** An item with its magnification: how much wider it gets, how far it moves, its scale. */
export interface MagnifiedItem extends MagnifyItem {
  grow: number;
  offset: number;
  scale: number;
}

/**
 * Magnify a row of Dock items for a pointer at pointerX: each tile within
 * MAG_REACH tiles of it grows toward MAG_MAX with a cosine falloff (none at
 * the edge of the reach, the most under the pointer), and the items are
 * offset left to right so the row makes room for the growth without
 * overlapping. growLeft/growRight: how much of it falls left and right of
 * the pointer (the pill widens by each).
 */
export function magnifyItems(
  pointerX: number,
  items: MagnifyItem[],
): { items: MagnifiedItem[]; growLeft: number; growRight: number } {
  // One tile width plus the gap between tiles, from the first tile (else 40px).
  const unit = (items.find((it) => it.tile)?.width ?? 40) + 4;
  const grown = items.map((it) => {
    const centre = it.left + it.width / 2;
    const t = Math.abs(pointerX - centre) / (MAG_REACH * unit);
    const grow = it.tile && t < 1 ? (it.width * (MAG_MAX - 1) * (1 + Math.cos(Math.PI * t))) / 2 : 0;
    return { ...it, centre, grow };
  });
  // The growth left of the pointer, each item's weighted by where the pointer
  // falls in it: 0 before it, 1 after it, in between proportionally.
  let growLeft = 0;
  let total = 0;
  for (const it of grown) {
    growLeft += it.grow * Math.min(1, Math.max(0, (pointerX - it.centre + it.width / 2) / (it.width || 1)));
    total += it.grow;
  }
  let left = 0;
  const out = grown.map((it): MagnifiedItem => {
    const offset = left + it.grow / 2 - growLeft;
    const scale = it.width ? 1 + it.grow / it.width : 1;
    left += it.grow;
    return { left: it.left, width: it.width, tile: it.tile, grow: it.grow, offset, scale };
  });
  return { items: out, growLeft, growRight: total - growLeft };
}

/** Whether the Dock magnifies: a fine pointer, no reduced motion, and not compact. */
export function magnifies(opts: { finePointer: boolean; reducedMotion: boolean; compact: boolean }): boolean {
  return opts.finePointer && !opts.reducedMotion && !opts.compact;
}

/**
 * Attach magnification to a Dock's nav: a mouse moving over it sets each
 * item's --mx (a tile's --m too) and the nav's --grow-l/--grow-r, one frame at
 * a time; leaving it, or the returned cleanup, removes them. The items are
 * nav.children, a [data-magnify-strip] child's children instead (the window
 * tiles, which scroll). enabled() is read on each move: magnifies().
 */
export function attachMagnify(nav: HTMLElement, opts: { enabled: () => boolean }): () => void {
  const styled = new Set<HTMLElement>();
  let pointerX = 0;
  let frame = 0;
  const clear = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    for (const el of styled) {
      el.style.removeProperty('--mx');
      el.style.removeProperty('--m');
    }
    styled.clear();
    nav.style.removeProperty('--grow-l');
    nav.style.removeProperty('--grow-r');
  };
  const apply = () => {
    frame = 0;
    const els: HTMLElement[] = [];
    for (const child of Array.from(nav.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.hasAttribute('data-magnify-strip')) {
        for (const el of Array.from(child.children)) if (el instanceof HTMLElement) els.push(el);
      } else {
        els.push(child);
      }
    }
    const layout: MagnifyItem[] = els.map((el) => ({
      left: el.offsetLeft,
      width: el.offsetWidth,
      tile: el.classList.contains('dock-tile') && !el.hasAttribute('data-off'),
    }));
    const { items, growLeft, growRight } = magnifyItems(pointerX, layout);
    items.forEach((it, i) => {
      const el = els[i];
      el.style.setProperty('--mx', `${it.offset.toFixed(2)}px`);
      if (it.tile) el.style.setProperty('--m', it.scale.toFixed(4));
      styled.add(el);
    });
    nav.style.setProperty('--grow-l', `${growLeft.toFixed(2)}px`);
    nav.style.setProperty('--grow-r', `${growRight.toFixed(2)}px`);
  };
  const move = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' || !opts.enabled()) {
      if (styled.size || frame) clear();
      return;
    }
    pointerX = e.clientX - nav.getBoundingClientRect().left - nav.clientLeft;
    if (!frame) frame = requestAnimationFrame(apply);
  };
  const leave = () => clear();
  nav.addEventListener('pointermove', move);
  nav.addEventListener('pointerleave', leave);
  return () => {
    nav.removeEventListener('pointermove', move);
    nav.removeEventListener('pointerleave', leave);
    clear();
  };
}
