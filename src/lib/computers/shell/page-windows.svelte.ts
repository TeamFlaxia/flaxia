// Flaxia Computers: the page's own windows (the XP frames over wland).
//
// The state half of the shell's window manager, separated from the frame
// component so the taskbar, the keyboard shortcuts and the launcher all act
// on the same list. Guest Wayland windows are not here: wland owns them, and
// the taskbar reads them through its window list.

import type { Rect, Size, Zone } from './snap.ts';
import { type Arrow, nextTile, tileRect } from './snap.ts';

export type PageWindowId = 'terminal' | 'display' | 'logs' | 'settings' | 'about' | 'taskmanager';

export interface PageWindowState {
  id: PageWindowId;
  title: string;
  /** An icon name of the shell's set. */
  icon: string;
  open: boolean;
  minimized: boolean;
  maximized: boolean;
  /** The tile it is snapped to, if any (a Half or quarter; "max" when maximized by a key). */
  zone: Zone | null;
  focused: boolean;
  rect: Rect;
  /** The rect before maximizing/snapping. */
  restore: Rect | null;
  z: number;
}

export interface PageWindowSpec {
  id: PageWindowId;
  title: string;
  icon: string;
  rect?: Partial<Rect>;
}

const DEFAULT_RECT = { x: 24, y: 24, w: 560, h: 340 };

/** The default windows and their first geometry (clamped to the stage when opened). */
export function defaultPageWindows(): Record<PageWindowId, PageWindowState> {
  const specs: PageWindowSpec[] = [
    { id: 'terminal', title: 'Terminal', icon: 'terminal', rect: { x: 28, y: 36, w: 620, h: 320 } },
    { id: 'display', title: 'Display', icon: 'monitor', rect: { x: 120, y: 80, w: 720, h: 480 } },
    { id: 'logs', title: 'Logs', icon: 'log', rect: { x: 420, y: 60, w: 420, h: 280 } },
    { id: 'settings', title: 'Settings', icon: 'sys', rect: { x: 140, y: 60, w: 760, h: 560 } },
    { id: 'about', title: 'About', icon: 'about', rect: { x: 200, y: 120, w: 480, h: 360 } },
    { id: 'taskmanager', title: 'Windows Task Manager', icon: 'activity', rect: { x: 180, y: 100, w: 560, h: 430 } },
  ];
  let z = 10;
  return Object.fromEntries(
    specs.map((spec) => [
      spec.id,
      {
        ...spec,
        open: false,
        minimized: false,
        maximized: false,
        zone: null,
        focused: false,
        rect: { ...DEFAULT_RECT, ...spec.rect },
        restore: null,
        z: z++,
      } satisfies PageWindowState,
    ]),
  ) as Record<PageWindowId, PageWindowState>;
}

/**
 * The page windows' state. Svelte 5 runes: this file is `.svelte.ts`.
 * Every method keeps exactly one window focused (the topmost open one when
 * the focused one closes or minimizes).
 */
export class PageWindows {
  windows = $state<Record<PageWindowId, PageWindowState>>(defaultPageWindows());

  /** The open windows, by z-order (bottom first). */
  get ordered(): PageWindowState[] {
    return Object.values(this.windows)
      .filter((w) => w.open)
      .sort((a, b) => a.z - b.z);
  }

  get focusedId(): PageWindowId | null {
    return this.ordered.find((w) => w.focused && !w.minimized)?.id ?? null;
  }

  get(id: PageWindowId): PageWindowState {
    return this.windows[id];
  }

  /** Open (or focus) a window, clamped into `area`. */
  open(id: PageWindowId, area: Size): void {
    const w = this.windows[id];
    if (w.open) {
      this.focus(id);
      return;
    }
    w.open = true;
    w.minimized = false;
    w.rect = clampRect(w.rect, area);
    this.focus(id);
  }

  focus(id: PageWindowId): void {
    const w = this.windows[id];
    if (!w.open) return;
    w.minimized = false;
    for (const other of Object.values(this.windows)) other.focused = other.id === id;
    w.z = Math.max(...Object.values(this.windows).map((o) => o.z)) + 1;
  }

  minimize(id: PageWindowId): void {
    const w = this.windows[id];
    if (!w.open || w.minimized) return;
    w.minimized = true;
    w.focused = false;
    this.focusTop();
  }

  restore(id: PageWindowId): void {
    const w = this.windows[id];
    if (!w.open) return;
    w.minimized = false;
    this.focus(id);
  }

  close(id: PageWindowId): void {
    const w = this.windows[id];
    w.open = false;
    w.minimized = false;
    w.focused = false;
    w.maximized = false;
    w.zone = null;
    w.restore = null;
    this.focusTop();
  }

  /** Maximize or back, keeping the window's own rect for the way back. */
  toggleMax(id: PageWindowId, area: Size): void {
    const w = this.windows[id];
    if (!w.open) return;
    if (w.maximized || w.zone === 'max') {
      w.maximized = false;
      w.zone = null;
      if (w.restore) w.rect = clampRect(w.restore, area);
      w.restore = null;
    } else {
      w.restore = { ...w.rect };
      w.rect = { x: 0, y: 0, w: area.w, h: area.h };
      w.maximized = true;
    }
    this.focus(id);
  }

  /** Snap to a tile (or maximize for "max"); the same tile again restores. */
  snap(id: PageWindowId, zone: Zone, area: Size): void {
    const w = this.windows[id];
    if (!w.open) return;
    if (w.zone === zone) {
      w.zone = null;
      w.maximized = false;
      if (w.restore) w.rect = clampRect(w.restore, area);
      w.restore = null;
      this.focus(id);
      return;
    }
    if (!w.restore) w.restore = { ...w.rect };
    w.zone = zone;
    if (zone === 'max') {
      w.maximized = true;
      w.rect = { x: 0, y: 0, w: area.w, h: area.h };
    } else {
      w.maximized = false;
      w.rect = tileRect(zone, area);
    }
    this.focus(id);
  }

  /** An arrow key (Ctrl-A then an arrow): move between tiles. */
  snapArrow(id: PageWindowId, key: Arrow, area: Size): void {
    const w = this.windows[id];
    if (!w.open) return;
    const next = nextTile(w.zone, key);
    if (next === null) {
      w.zone = null;
      w.maximized = false;
      if (w.restore) w.rect = clampRect(w.restore, area);
      w.restore = null;
      this.focus(id);
    } else {
      this.snap(id, next, area);
    }
  }

  /** A drag or resize moved the window: its own rect, no longer snapped. */
  setRect(id: PageWindowId, rect: Rect): void {
    const w = this.windows[id];
    if (!w.open) return;
    w.rect = rect;
    if (w.zone && w.zone !== 'max') {
      w.zone = null;
      w.restore = null;
    }
  }

  /** Drag started from a snapped/maximized window: it becomes floating again. */
  detachForDrag(id: PageWindowId, area: Size): Rect {
    const w = this.windows[id];
    if (w.restore && (w.maximized || w.zone)) {
      const kept = clampRect(w.restore, area);
      w.maximized = false;
      w.zone = null;
      w.restore = null;
      w.rect = kept;
    }
    return { ...w.rect };
  }

  /** The focused window, or null. */
  focusedWindow(): PageWindowState | null {
    const id = this.focusedId;
    return id ? this.windows[id] : null;
  }

  private focusTop(): void {
    const top = this.ordered.filter((w) => !w.minimized).sort((a, b) => b.z - a.z)[0];
    for (const w of Object.values(this.windows)) w.focused = w === top;
  }
}

/** Keep a window on the stage: at least 120px of its title bar visible. */
export function clampRect(rect: Rect, area: Size, minW = 240, minH = 140): Rect {
  const w = Math.min(Math.max(rect.w, minW), Math.max(minW, area.w));
  const h = Math.min(Math.max(rect.h, minH), Math.max(minH, area.h));
  const x = Math.min(Math.max(rect.x, -w + 120), Math.max(0, area.w - 120));
  const y = Math.min(Math.max(rect.y, 0), Math.max(0, area.h - 32));
  return { x, y, w, h };
}
