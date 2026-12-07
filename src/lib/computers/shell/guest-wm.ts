// Flaxia Computers: snapping the guest's Wayland windows from the page.
//
// wland's own window manager owns dragging and sizing, but the engine can
// tile a toplevel from the embedder's side (Engine.setTiled): the app gets
// xdg_toplevel's tiled states and one configure at the tile's size, exactly
// as a compositor's own snap does. WindowEntry exposes no conn/surface, but
// its key is wland's `c<conn>s<surface>` (view.mjs keyOf), the same key the
// engine's calls take. This module parses that key, keeps each window's
// pre-snap size, and tiles/restores it.
//
// The bits are wland's EDGE_* mask (engine.d.mts): top 1, bottom 2, left 4,
// right 8.

import type { WindowEntry } from 'wland/client';
import { type Rect, type Size, type Snap, tileRect, type Zone } from './snap.ts';

export const EDGE_TOP = 1;
export const EDGE_BOTTOM = 2;
export const EDGE_LEFT = 4;
export const EDGE_RIGHT = 8;

/** The engine calls this module makes: the real one is `wland.engine`. */
export interface GuestEngine {
  setTiled(conn: number, surface: number, edges: number, width?: number, height?: number): number;
  requestResize(conn: number, surface: number, width: number, height: number): number;
}

/** A guest window as the tiler needs it: the entry and its current content size. */
export interface TileTarget {
  entry: WindowEntry;
  /** The window's content size now (ViewWindow.acked), or null when unknown. */
  size: Size | null;
}

/** `c<conn>s<surface>` (wland's WindowEntry.key) as numbers, or null. */
export function parseWindowKey(key: string): { conn: number; surface: number } | null {
  const m = /^c(\d+)s(\d+)$/.exec(key);
  if (!m) return null;
  const conn = Number(m[1]);
  const surface = Number(m[2]);
  return Number.isSafeInteger(conn) && Number.isSafeInteger(surface) ? { conn, surface } : null;
}

/** The tiled edges of a snap: the workspace's sides the tile touches. */
export function edgesFor(snap: Snap): number {
  switch (snap) {
    case 'left':
      return EDGE_LEFT | EDGE_TOP | EDGE_BOTTOM;
    case 'right':
      return EDGE_RIGHT | EDGE_TOP | EDGE_BOTTOM;
    case 'tl':
      return EDGE_LEFT | EDGE_TOP;
    case 'tr':
      return EDGE_RIGHT | EDGE_TOP;
    case 'bl':
      return EDGE_LEFT | EDGE_BOTTOM;
    case 'br':
      return EDGE_RIGHT | EDGE_BOTTOM;
  }
}

/** What a window was before it was tiled: its content size and zone. */
interface Saved {
  w: number;
  h: number;
  zone: Snap | 'max';
}

/**
 * Tiles guest windows into the workspace's halves and quarters, and puts
 * them back. One instance per desktop (it keeps the saved sizes).
 */
export class GuestTiler {
  readonly #engine: GuestEngine;
  readonly #area: () => Size;
  readonly #saved = new Map<string, Saved>();

  constructor(engine: GuestEngine, area: () => Size) {
    this.#engine = engine;
    this.#area = area;
  }

  /** The zone a window is tiled to, if this tiler did it. */
  zoneOf(key: string): Snap | 'max' | null {
    return this.#saved.get(key)?.zone ?? null;
  }

  /**
   * Tile `target` to `zone`; a zone it already has restores it instead (the
   * taskbar's "Tile Left" pressed twice). Returns what it did.
   */
  toggle(target: TileTarget, zone: Zone): 'tiled' | 'restored' | 'failed' {
    const { entry } = target;
    const at = parseWindowKey(entry.key);
    if (!at) return 'failed';
    const saved = this.#saved.get(entry.key);
    if (saved?.zone === zone) {
      this.restore(target);
      return 'restored';
    }
    const area = this.#area();
    if (area.w <= 0 || area.h <= 0) return 'failed';
    // Remember only the first pre-tile geometry: tiling from one zone to
    // another must still restore the window's own size.
    if (!saved) {
      this.#saved.set(entry.key, {
        w: target.size?.w ?? area.w,
        h: target.size?.h ?? area.h,
        zone,
      });
    } else {
      saved.zone = zone;
    }
    if (zone === 'max') {
      entry.setMaximized(true);
      return 'tiled';
    }
    const r: Rect = tileRect(zone, area);
    this.#engine.setTiled(at.conn, at.surface, edgesFor(zone), r.w, r.h);
    return 'tiled';
  }

  /** Put the window back to its own size (and unmaximize it). */
  restore(target: TileTarget): boolean {
    const { entry } = target;
    const at = parseWindowKey(entry.key);
    if (!at) return false;
    const saved = this.#saved.get(entry.key);
    this.#saved.delete(entry.key);
    if (entry.maximized) entry.setMaximized(false);
    this.#engine.setTiled(at.conn, at.surface, 0);
    if (saved) this.#engine.requestResize(at.conn, at.surface, saved.w, saved.h);
    return true;
  }

  /** The window went: forget its saved size. */
  forget(key: string): void {
    this.#saved.delete(key);
  }
}
