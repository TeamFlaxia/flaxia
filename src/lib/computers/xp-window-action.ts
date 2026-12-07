// Svelte action for the in-page XP windows: drag by the title bar, resize from
// the corner handle, raise on focus, and stay clamped to the desktop stage
// (also when the stage itself resizes). The geometry lives in
// `xp-window-layout.ts`; this file only wires pointer events and styles.
import type { Action } from 'svelte/action';
import {
  clampWindowRect,
  moveWindowRect,
  type Rect,
  resizeWindowRect,
  type Size,
  XP_WINDOW_MIN,
} from './xp-window-layout.ts';

export interface XpWindowOptions {
  /** The desired rect. A new object (maximize/restore) is applied; the same object is ignored. */
  rect: Rect;
  min?: Size;
  /** Defaults to the window's parent element (the desktop stage). */
  bounds?: HTMLElement | null;
  /** Called after a drag/resize ends, or when the stage re-clamps the window. */
  onRectChange?: (rect: Rect) => void;
}

/** Shared across windows so the last one touched is always on top. */
let nextZ = 10;

function sizeOf(element: HTMLElement | null | undefined): Size {
  return { width: element?.clientWidth ?? 0, height: element?.clientHeight ?? 0 };
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

export const xpWindow: Action<HTMLElement, XpWindowOptions> = (node, initial) => {
  let options = initial;
  let rect = options.rect;
  const min = () => options.min ?? XP_WINDOW_MIN;
  const bounds = () => options.bounds ?? node.parentElement;
  const boundsSize = () => sizeOf(bounds());

  const apply = (): void => {
    node.style.left = `${rect.left}px`;
    node.style.top = `${rect.top}px`;
    node.style.width = `${rect.width}px`;
    node.style.height = `${rect.height}px`;
  };

  const raise = (): void => {
    node.style.zIndex = String(++nextZ);
  };

  // The last rect this action reported or applied. Re-renders pass a stale
  // rect while a drag is in flight; comparing by value keeps the clock tick
  // from snapping the window back under the pointer.
  let settled: Rect = rect;

  const notify = (): void => {
    settled = rect;
    options.onRectChange?.(rect);
  };

  rect = clampWindowRect(rect, boundsSize(), min());
  settled = rect;
  apply();
  raise();

  const titleBar = node.querySelector<HTMLElement>('.title-bar');
  const resizeHandle = node.querySelector<HTMLElement>('.xp-resize-handle');

  function start(event: PointerEvent, mode: 'move' | 'resize'): void {
    if (event.button !== 0 || !event.isPrimary) return;
    // Title-bar buttons minimize/maximize/close: never start a drag on them.
    if (mode === 'move' && (event.target as HTMLElement | null)?.closest('button')) return;
    event.preventDefault();
    raise();

    const startX = event.clientX;
    const startY = event.clientY;
    const startRect = rect;
    const pointerId = event.pointerId;
    node.dataset.xpDragging = mode;
    node.style.cursor = mode === 'move' ? 'grabbing' : 'nwse-resize';
    node.style.userSelect = 'none';

    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      rect =
        mode === 'move'
          ? moveWindowRect(startRect, dx, dy, boundsSize())
          : resizeWindowRect(startRect, dx, dy, boundsSize(), min());
      apply();
    };
    const onEnd = (endEvent: PointerEvent): void => {
      if (endEvent.pointerId !== pointerId) return;
      delete node.dataset.xpDragging;
      node.style.cursor = '';
      node.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      // Report where it actually ended (the clamp may differ from the pointer).
      notify();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  }

  const onTitlePointerDown = (event: PointerEvent): void => start(event, 'move');
  const onResizePointerDown = (event: PointerEvent): void => start(event, 'resize');
  titleBar?.addEventListener('pointerdown', onTitlePointerDown);
  resizeHandle?.addEventListener('pointerdown', onResizePointerDown);

  // A window that no longer fits (smaller viewport, rotated phone) is pulled
  // back in instead of hanging off the desktop.
  const boundsEl = bounds();
  const observer =
    boundsEl && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          const next = clampWindowRect(rect, boundsSize(), min());
          if (sameRect(next, rect)) return;
          rect = next;
          apply();
          notify();
        })
      : null;
  if (observer && boundsEl) observer.observe(boundsEl);

  return {
    update(next: XpWindowOptions) {
      options = next;
      if (sameRect(next.rect, settled)) return;
      rect = clampWindowRect(next.rect, boundsSize(), min());
      settled = rect;
      apply();
    },
    destroy() {
      observer?.disconnect();
      titleBar?.removeEventListener('pointerdown', onTitlePointerDown);
      resizeHandle?.removeEventListener('pointerdown', onResizePointerDown);
    },
  };
};
