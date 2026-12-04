// Flaxia Computers: what the taskbar renders from wland's window list.
//
// wland calls `onWindowsChange` whenever a window opens/closes, its title or
// app id changes, or its minimized/maximized/fullscreen/focus state changes;
// `wland.windows()` returns `WindowEntry`s (already snapshots — `raise()`,
// `minimize()`, `restore()`, `setMaximized()`, `setFullscreen()`, `close()`
// are actions on them). The page re-reads the list and renders it; this just
// drops nothing and is safe when there is no wland yet.
import type { WindowEntry } from 'wland/client';

/** The window list to render; empty before the desktop attaches. */
export function snapshotWindows(wland: { windows(): WindowEntry[] } | null | undefined): WindowEntry[] {
  return wland?.windows() ?? [];
}
