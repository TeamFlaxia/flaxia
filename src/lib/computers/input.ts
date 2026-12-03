// Flaxia Computers: keyboard and pointer input on unkernel's evdev tablet.
//
// The canvas is the input surface: pointer moves are absolute positions,
// buttons map to evdev tablet buttons, and keydown/keyup forward DOM key
// codes to Linux ones. Returns a cleanup that removes the listeners; the
// runtime's dispose releases any still-held buttons.

import type { Evdev } from 'unkernel/web';

/** The few module members the input mapping needs. */
type InputModule = Pick<
  typeof import('unkernel/web'),
  'ABS_MAX' | 'BTN_LEFT' | 'BTN_MIDDLE' | 'BTN_RIGHT' | 'domCodeToLinux'
>;

export function attachInput(canvas: HTMLCanvasElement, evdev: Evdev, mod: InputModule): () => void {
  const cleanups: Array<() => void> = [];
  const listen = <K extends keyof HTMLElementEventMap>(
    type: K,
    handler: (event: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void => {
    const wrapped = handler as EventListener;
    canvas.addEventListener(type, wrapped, options);
    cleanups.push(() => canvas.removeEventListener(type, wrapped, options));
  };
  const point = (event: PointerEvent | MouseEvent): { x: number; y: number } => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * mod.ABS_MAX,
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) * mod.ABS_MAX,
    };
  };
  const button = (event: PointerEvent): number =>
    event.button === 2 ? mod.BTN_RIGHT : event.button === 1 ? mod.BTN_MIDDLE : mod.BTN_LEFT;
  listen('pointerdown', (event) => {
    canvas.focus();
    const p = point(event);
    evdev.moveTo(p.x, p.y);
    evdev.tabletButton(button(event), true);
    canvas.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });
  listen('pointermove', (event) => {
    const p = point(event);
    evdev.moveTo(p.x, p.y);
  });
  const release = (event: PointerEvent): void => {
    evdev.tabletButton(button(event), false);
    if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  };
  listen('pointerup', release);
  listen('pointercancel', release);
  listen('pointerleave', () => evdev.releaseAll());
  listen('contextmenu', (event) => event.preventDefault());
  listen(
    'wheel',
    (event) => {
      evdev.tabletWheel(Math.sign(event.deltaY));
      event.preventDefault();
    },
    { passive: false },
  );
  listen('keydown', (event) => {
    const code = mod.domCodeToLinux(event.code);
    if (code === undefined) return;
    evdev.key(code, true);
    event.preventDefault();
  });
  listen('keyup', (event) => {
    const code = mod.domCodeToLinux(event.code);
    if (code === undefined) return;
    evdev.key(code, false);
    event.preventDefault();
  });
  listen('blur', () => evdev.releaseAll());
  return () => {
    for (const cleanup of cleanups.splice(0)) {
      try {
        cleanup();
      } catch {
        // Listener removal is best-effort during teardown.
      }
    }
  };
}
