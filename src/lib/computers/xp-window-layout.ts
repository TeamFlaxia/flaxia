// Pure geometry for the Windows XP-style windows inside Flaxia Computers.
//
// The in-page windows (Terminal, Display, Logs) are ours, not wland's: these
// helpers keep them inside the desktop stage while they are moved, resized or
// maximized. The Svelte action in `xp-window-action.ts` applies the result.

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface XpWindowState {
  /** What the window shows now. */
  rect: Rect;
  /** The floating rect restored when a maximized window is un-maximized. */
  normal: Rect;
  maximized: boolean;
}

export const XP_WINDOW_MIN: Size = { width: 260, height: 160 };

// Not `createXpWindowState`: tests/legacy-adapters.test.ts flags bare
// `create[A-Z]*(` calls in Svelte files as legacy DOM factories.
export function initialXpWindowState(rect: Rect): XpWindowState {
  return { rect, normal: rect, maximized: false };
}

/** Keep the rect fully inside the stage, at least `min` (or the stage) and never larger than it. */
export function clampWindowRect(rect: Rect, bounds: Size, min: Size = XP_WINDOW_MIN): Rect {
  const boundsWidth = Math.max(0, bounds.width);
  const boundsHeight = Math.max(0, bounds.height);
  const width = Math.min(Math.max(rect.width, Math.min(min.width, boundsWidth)), boundsWidth);
  const height = Math.min(Math.max(rect.height, Math.min(min.height, boundsHeight)), boundsHeight);
  const left = Math.min(Math.max(rect.left, 0), boundsWidth - width);
  const top = Math.min(Math.max(rect.top, 0), boundsHeight - height);
  return { left, top, width, height };
}

export function moveWindowRect(rect: Rect, dx: number, dy: number, bounds: Size): Rect {
  return clampWindowRect({ ...rect, left: rect.left + dx, top: rect.top + dy }, bounds);
}

/**
 * Resize from the bottom-right corner: left/top stay put, and the window grows
 * only into the space that is actually left of the stage edge.
 */
export function resizeWindowRect(rect: Rect, dx: number, dy: number, bounds: Size, min: Size = XP_WINDOW_MIN): Rect {
  const maxWidth = Math.max(0, bounds.width - rect.left);
  const maxHeight = Math.max(0, bounds.height - rect.top);
  const width = Math.min(Math.max(rect.width + dx, Math.min(min.width, maxWidth)), maxWidth);
  const height = Math.min(Math.max(rect.height + dy, Math.min(min.height, maxHeight)), maxHeight);
  return { ...rect, width, height };
}

/** Maximize to the whole stage, or restore the floating rect. */
export function toggleMaximized(state: XpWindowState, bounds: Size): XpWindowState {
  if (state.maximized) {
    return { rect: clampWindowRect(state.normal, bounds), normal: state.normal, maximized: false };
  }
  return {
    rect: clampWindowRect({ left: 0, top: 0, width: bounds.width, height: bounds.height }, bounds),
    normal: state.rect,
    maximized: true,
  };
}

/** Adopt a rect the user dragged/resized: dragging a maximized window un-maximizes it. */
export function withWindowRect(state: XpWindowState, rect: Rect): XpWindowState {
  return { rect, normal: rect, maximized: false };
}
