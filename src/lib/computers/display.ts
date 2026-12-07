// Flaxia Computers: a canvas that paints the guest framebuffer and forwards
// keyboard, pointer and wheel input to the guest's evdev devices.
import type { DisplayFrame, Evdev } from 'unkernel/web';
import { BTN_LEFT, BTN_MIDDLE, BTN_RIGHT, domCodeToLinux } from 'unkernel/web';

export interface DisplaySource {
  frame(out?: Uint8ClampedArray): DisplayFrame | null;
  readonly evdev: Evdev | undefined;
  readonly displayMode: { width: number; height: number } | null;
}

export interface DisplaySurface {
  dispose(): void;
  focus(): void;
}

export function startDisplaySurface(canvas: HTMLCanvasElement, source: DisplaySource): DisplaySurface {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Flaxia Computers: the Display needs a 2D canvas');
  let raf = 0;
  let disposed = false;
  let image: ImageData | null = null;
  canvas.tabIndex = 0;

  const paint = () => {
    if (disposed) return;
    raf = requestAnimationFrame(paint);
    const mode = source.displayMode;
    if (!mode) return;
    if (canvas.width !== mode.width || canvas.height !== mode.height) {
      canvas.width = mode.width;
      canvas.height = mode.height;
      image = null;
    }
    if (!image) image = new ImageData(mode.width, mode.height);
    const frame = source.frame(image.data);
    if (frame) ctx.putImageData(image, 0, 0);
  };
  raf = requestAnimationFrame(paint);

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
    if (evdev.key(code, down)) e.preventDefault();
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
    if (dx || dy) evdev.move(dx, dy);
    e.preventDefault();
  };
  const buttonCode = (button: number) =>
    button === 0 ? BTN_LEFT : button === 1 ? BTN_MIDDLE : button === 2 ? BTN_RIGHT : 0;
  const onPointerDown = (e: PointerEvent) => {
    canvas.focus();
    if (document.pointerLockElement !== canvas) void canvas.requestPointerLock();
    const evdev = source.evdev;
    const code = buttonCode(e.button);
    if (evdev?.mouseOpen && code) evdev.button(code, true);
    e.preventDefault();
  };
  const onPointerUp = (e: PointerEvent) => {
    const evdev = source.evdev;
    const code = buttonCode(e.button);
    if (evdev?.mouseOpen && code) evdev.button(code, false);
  };
  const onWheel = (e: WheelEvent) => {
    const evdev = source.evdev;
    if (!evdev?.mouseOpen) return;
    evdev.wheel(e.deltaY > 0 ? -1 : 1);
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
