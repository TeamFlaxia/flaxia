// Flaxia Computers: a canvas that paints the guest framebuffer and forwards
// keyboard, pointer and wheel input to the guest's evdev devices.
import type { DisplayFrame, Evdev } from 'unkernel/web';
import { BTN_LEFT, BTN_MIDDLE, BTN_RIGHT, domCodeToLinux } from 'unkernel/web';

export interface DisplaySource {
  frame(out?: Uint8ClampedArray): DisplayFrame | null;
  /** Ask for a newer frame without converting the current one; absent without one. */
  requestFrame?(): void;
  /** Counts frames received with new pixels; absent when the source cannot tell. */
  readonly frameSeq?: number;
  readonly evdev: Evdev | undefined;
  readonly displayMode: { width: number; height: number } | null;
}

export interface DisplaySurface {
  dispose(): void;
  focus(): void;
}

// Frames without new pixels that stop the animation loop: a slow poll then
// asks for the next frame until the picture changes again (or input arrives).
const IDLE_FRAMES = 2;
const IDLE_POLL_MS = 100;

export function startDisplaySurface(canvas: HTMLCanvasElement, source: DisplaySource): DisplaySurface {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Flaxia Computers: the Display needs a 2D canvas');
  let raf = 0;
  let poll = 0;
  let flushRaf = 0;
  let disposed = false;
  let image: ImageData | null = null;
  // The frame generation already painted; null until the first frame.
  let lastSeq: number | null = null;
  let still = 0;
  let moveX = 0;
  let moveY = 0;
  let wheelClicks = 0;
  canvas.tabIndex = 0;

  const draw = (): boolean => {
    const mode = source.displayMode;
    if (!mode) {
      image = null;
      lastSeq = null;
      return false;
    }
    if (canvas.width !== mode.width || canvas.height !== mode.height) {
      canvas.width = mode.width;
      canvas.height = mode.height;
      image = null;
      lastSeq = null;
    }
    const seq = source.frameSeq;
    if (seq !== undefined && seq === lastSeq) {
      // Unchanged: ask for the next frame but copy and upload nothing.
      source.requestFrame?.();
      return false;
    }
    if (!image) image = new ImageData(mode.width, mode.height);
    const frame = source.frame(image.data);
    if (!frame) return false;
    if (seq !== undefined) lastSeq = seq;
    ctx.putImageData(image, 0, 0);
    return true;
  };

  const tick = () => {
    raf = 0;
    if (disposed) return;
    if (draw()) still = 0;
    else if (source.frameSeq !== undefined) still += 1;
    schedule();
  };

  const schedule = () => {
    if (disposed || raf || poll) return;
    if (source.frameSeq === undefined || still < IDLE_FRAMES) {
      raf = requestAnimationFrame(tick);
      return;
    }
    // The source can report frame generations and nothing changed: poll
    // slowly instead of keeping an animation frame alive.
    poll = window.setTimeout(() => {
      poll = 0;
      tick();
    }, IDLE_POLL_MS);
  };

  // Resume painting at once (input may change the guest's picture).
  const wake = () => {
    if (disposed) return;
    still = 0;
    if (poll) {
      clearTimeout(poll);
      poll = 0;
    }
    if (!raf) raf = requestAnimationFrame(tick);
  };

  // Pointer moves and wheel clicks are sent once per animation frame, summed,
  // so a high-rate mouse does not flood the worker with events.
  const flushInput = () => {
    flushRaf = 0;
    const evdev = source.evdev;
    if (!evdev?.mouseOpen) {
      moveX = 0;
      moveY = 0;
      wheelClicks = 0;
      return;
    }
    if (moveX || moveY) {
      evdev.move(moveX, moveY);
      moveX = 0;
      moveY = 0;
    }
    if (wheelClicks) {
      evdev.wheel(wheelClicks);
      wheelClicks = 0;
    }
  };
  const queueInput = () => {
    if (!flushRaf) flushRaf = requestAnimationFrame(flushInput);
  };

  // Send what is pending before a discrete event (a button) so the guest
  // sees the same order as before.
  const flushNow = () => {
    if (!flushRaf) return;
    cancelAnimationFrame(flushRaf);
    flushInput();
  };

  schedule();

  const scale = () => {
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || canvas.width;
    const h = rect.height || canvas.height;
    return { x: canvas.width / w, y: canvas.height / h };
  };

  const key = (e: KeyboardEvent, down: boolean) => {
    const evdev = source.evdev;
    if (!evdev?.keyboardOpen) return;
    const code = domCodeToLinux(e.code);
    if (code === undefined) return;
    if (evdev.key(code, down)) {
      e.preventDefault();
      wake();
    }
  };
  const onKeyDown = (e: KeyboardEvent) => key(e, true);
  const onKeyUp = (e: KeyboardEvent) => key(e, false);

  const onPointerMove = (e: PointerEvent) => {
    const evdev = source.evdev;
    if (!evdev?.mouseOpen) return;
    const s = scale();
    const locked = document.pointerLockElement === canvas;
    const dx =
      (locked ? e.movementX : e.offsetX - (canvas.dataset.lastX ? Number(canvas.dataset.lastX) : e.offsetX)) * s.x;
    const dy =
      (locked ? e.movementY : e.offsetY - (canvas.dataset.lastY ? Number(canvas.dataset.lastY) : e.offsetY)) * s.y;
    if (!locked) {
      canvas.dataset.lastX = String(e.offsetX);
      canvas.dataset.lastY = String(e.offsetY);
    }
    if (dx || dy) {
      moveX += dx;
      moveY += dy;
      queueInput();
    }
    wake();
    e.preventDefault();
  };
  const buttonCode = (button: number) =>
    button === 0 ? BTN_LEFT : button === 1 ? BTN_MIDDLE : button === 2 ? BTN_RIGHT : 0;
  const onPointerDown = (e: PointerEvent) => {
    canvas.focus();
    if (document.pointerLockElement !== canvas) void canvas.requestPointerLock();
    const evdev = source.evdev;
    const code = buttonCode(e.button);
    flushNow();
    if (evdev?.mouseOpen && code) evdev.button(code, true);
    wake();
    e.preventDefault();
  };
  const onPointerUp = (e: PointerEvent) => {
    const evdev = source.evdev;
    const code = buttonCode(e.button);
    flushNow();
    if (evdev?.mouseOpen && code) evdev.button(code, false);
  };
  const onWheel = (e: WheelEvent) => {
    const evdev = source.evdev;
    if (!evdev?.mouseOpen) return;
    wheelClicks += e.deltaY > 0 ? -1 : 1;
    queueInput();
    wake();
    e.preventDefault();
  };

  canvas.addEventListener('keydown', onKeyDown);
  canvas.addEventListener('keyup', onKeyUp);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  return {
    focus: () => canvas.focus(),
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(raf);
      cancelAnimationFrame(flushRaf);
      clearTimeout(poll);
      moveX = 0;
      moveY = 0;
      wheelClicks = 0;
      canvas.removeEventListener('keydown', onKeyDown);
      canvas.removeEventListener('keyup', onKeyUp);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      if (document.pointerLockElement === canvas) document.exitPointerLock();
    },
  };
}
