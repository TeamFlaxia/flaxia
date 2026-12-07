// Flaxia Computers: the shell's small preferences in localStorage.
//
// A port of unkernel's immediate preferences (web/src/prefs.ts + the
// `kw.*` keys ui.ts, desktop.ts, pins.ts and autohide.ts keep), under one
// JSON object so a single storage event syncs every tab. Storage may be
// refused (a private window, blocked site data): reads then give the
// defaults and writes do nothing.
//
// These are the shell's own (look and behaviour). Kernel settings that need
// a reboot are not here: Flaxia Computers boots one fixed machine.

export type WallpaperId = 'bliss' | 'azure' | 'dusk' | 'solid';

export interface ShellPrefs {
  /** Desktop wallpaper. */
  wallpaper: WallpaperId;
  /** Dim the wallpaper behind the windows, 0 to 80 %. */
  dim: number;
  /** Blur the wallpaper (where the browser supports it). */
  blur: boolean;
  /** Hide the taskbar while a maximized window is shown, revealing it at the bottom edge. */
  taskbarAutoHide: boolean;
  /** Window open/close/minimize animations. */
  animations: boolean;
  /** Terminal font size, px. */
  fontSize: number;
  /** App ids kept in the taskbar, in order. */
  pins: string[];
  /** The Launcher remembers its last search. */
  launcherQuery: string;
}

export const PREFS_KEY = 'flaxia.computers.prefs';

export const DEFAULT_PREFS: Readonly<ShellPrefs> = Object.freeze({
  wallpaper: 'bliss',
  dim: 0,
  blur: false,
  taskbarAutoHide: true,
  animations: true,
  fontSize: 13,
  pins: ['terminal', 'settings', 'docs'],
  launcherQuery: '',
});

const WALLPAPERS: readonly WallpaperId[] = ['bliss', 'azure', 'dusk', 'solid'];

function clean(value: unknown): Partial<ShellPrefs> {
  if (!value || typeof value !== 'object') return {};
  const raw = value as Record<string, unknown>;
  const out: Partial<ShellPrefs> = {};
  if (typeof raw.wallpaper === 'string' && WALLPAPERS.includes(raw.wallpaper as WallpaperId)) {
    out.wallpaper = raw.wallpaper as WallpaperId;
  }
  if (typeof raw.dim === 'number' && Number.isFinite(raw.dim)) out.dim = Math.min(80, Math.max(0, Math.round(raw.dim)));
  if (typeof raw.blur === 'boolean') out.blur = raw.blur;
  if (typeof raw.taskbarAutoHide === 'boolean') out.taskbarAutoHide = raw.taskbarAutoHide;
  if (typeof raw.animations === 'boolean') out.animations = raw.animations;
  if (typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize)) {
    out.fontSize = Math.min(24, Math.max(10, Math.round(raw.fontSize)));
  }
  if (Array.isArray(raw.pins)) out.pins = raw.pins.filter((x): x is string => typeof x === 'string' && x.length > 0);
  if (typeof raw.launcherQuery === 'string') out.launcherQuery = raw.launcherQuery.slice(0, 120);
  return out;
}

/** The saved preferences, over the defaults. */
export function loadPrefs(storage: Pick<Storage, 'getItem'> | null = storageOrNull()): ShellPrefs {
  try {
    const raw = storage?.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    return { ...DEFAULT_PREFS, ...clean(JSON.parse(raw)) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** Merge `patch` into the saved preferences; returns the new value (or the current one when storage refuses). */
export function savePrefs(
  patch: Partial<ShellPrefs>,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = storageOrNull(),
): ShellPrefs {
  const next = { ...loadPrefs(storage), ...clean(patch) };
  try {
    storage?.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // Storage refused: the shell keeps the value in memory for this tab.
  }
  return next;
}

function storageOrNull(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
