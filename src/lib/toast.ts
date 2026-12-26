/**
 * Toasts: a shadcn-style card (bg-elevated + hairline + shadow) that slides up
 * from the bottom, shows a 2px primary progress line for its 3s lifetime,
 * then slides back down.
 *
 * Presentation lives in src/styles/redesign/overlays.css (.fx-toast); this
 * module only builds the live region, arms the timers and cleans up.
 */
const TOAST_LIFETIME_MS = 3000;
const TOAST_EXIT_MS = 100;
const TOAST_MAX = 4;
const TOAST_SHIFT_MS = 150;

let layer: HTMLDivElement | null = null;
let toastCounter = 0;

export type ToastVariant = 'error' | 'success' | 'info' | 'warning';

export interface ToastAction {
  label: string;
  onClick?: () => void;
}

export interface ShowToastOptions {
  /** error interrupts assertively; the others are announced politely. */
  variant?: ToastVariant;
  /** Renders an action button (e.g. Undo); clicking it dismisses the toast. */
  action?: ToastAction;
  /** Milliseconds before auto-dismiss. `Infinity` keeps the toast until dismissed. */
  durationMs?: number;
  /** Reusing an id replaces the toast already showing with that id. */
  id?: string | number;
}

function prefersReducedMotion(): boolean {
  if (typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Single fixed container so stacked toasts never overlap and stay centred. */
function getLayer(): HTMLDivElement {
  if (layer?.isConnected) return layer;
  layer = document.createElement('div');
  layer.id = 'fx-toast-layer';
  document.body.appendChild(layer);
  return layer;
}

/** Slide the remaining toasts into their new positions after one is removed. */
function animateStackShift(moving: HTMLElement[], before: Map<HTMLElement, DOMRect>): void {
  if (prefersReducedMotion()) return;
  for (const el of moving) {
    const previous = before.get(el);
    if (!previous) continue;
    const delta = previous.top - el.getBoundingClientRect().top;
    if (!delta) continue;
    el.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
      duration: TOAST_SHIFT_MS,
      easing: 'ease-out',
    });
  }
}

export function showToast(message: string, isErrorOrOptions: boolean | ShowToastOptions = false): string {
  const options: ShowToastOptions =
    typeof isErrorOrOptions === 'boolean' ? { variant: isErrorOrOptions ? 'error' : undefined } : isErrorOrOptions;
  const variant = options.variant;
  const isError = variant === 'error';
  toastCounter += 1;
  const toastId = String(options.id ?? `fx-toast-${toastCounter}`);
  const lifetime =
    options.durationMs === Infinity
      ? Infinity
      : typeof options.durationMs === 'number' && options.durationMs > 0
        ? options.durationMs
        : TOAST_LIFETIME_MS;
  const reducedMotion = prefersReducedMotion();
  const toast = document.createElement('div');
  toast.className = 'fx-toast';
  toast.dataset.toastId = toastId;
  if (variant) toast.dataset.variant = variant;
  // Errors interrupt (alert/assertive); everything else is announced politely.
  toast.setAttribute('role', isError ? 'alert' : 'status');
  toast.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  toast.setAttribute('aria-atomic', 'true');

  const dot = document.createElement('span');
  dot.className = 'fx-toast__dot';
  dot.setAttribute('aria-hidden', 'true');

  const text = document.createElement('span');
  text.className = 'fx-toast__message';

  const progress = document.createElement('span');
  progress.className = 'fx-toast__progress';
  progress.setAttribute('aria-hidden', 'true');

  let actionButton: HTMLButtonElement | null = null;
  if (options.action) {
    actionButton = document.createElement('button');
    actionButton.type = 'button';
    actionButton.className = 'fx-toast__action';
    actionButton.textContent = options.action.label;
  }

  if (lifetime === Infinity) {
    progress.style.animation = 'none';
  } else if (lifetime !== TOAST_LIFETIME_MS) {
    progress.style.animationDuration = `${lifetime}ms`;
  }

  toast.appendChild(dot);
  toast.appendChild(text);
  if (actionButton) toast.appendChild(actionButton);
  toast.appendChild(progress);

  // Append first, then fill the live region so assistive tech observes a
  // content change instead of an already-populated node.
  const host = getLayer();
  // Reusing an id replaces the toast already showing with that id.
  for (const el of Array.from(host.children)) {
    if (el instanceof HTMLElement && el.dataset.toastId === toastId) el.remove();
  }
  host.appendChild(toast);
  text.textContent = message;

  // Never let the stack grow without bound.
  while (host.children.length > TOAST_MAX) host.firstElementChild?.remove();

  const remove = () => {
    toast.remove();
  };

  const dismiss = () => {
    if (reducedMotion) {
      remove();
      return;
    }
    if (toast.classList.contains('is-leaving')) return;
    const moving = Array.from(host.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el !== toast,
    );
    const before = new Map(moving.map((el) => [el, el.getBoundingClientRect()]));
    toast.classList.add('is-leaving');

    let removed = false;
    const finish = () => {
      if (removed) return;
      removed = true;
      toast.removeEventListener('animationend', onAnimationEnd);
      remove();
      animateStackShift(moving, before);
    };
    const onAnimationEnd = (event: AnimationEvent) => {
      // The progress bar finishes on its own schedule; only the exit counts.
      if (event.target === toast && event.animationName === 'fx-toast-out') finish();
    };
    toast.addEventListener('animationend', onAnimationEnd);
    window.setTimeout(finish, TOAST_EXIT_MS + 60);
  };

  if (actionButton && options.action) {
    const action = options.action;
    actionButton.addEventListener('click', () => {
      dismiss();
      action.onClick?.();
    });
  }

  // Hovering or focusing holds the toast (and its progress line) open; the
  // remaining lifetime is preserved instead of restarting from zero.
  let remaining = lifetime;
  let startedAt = 0;
  let timer = 0;
  let paused = false;
  const arm = () => {
    if (lifetime === Infinity) return;
    startedAt = performance.now();
    timer = window.setTimeout(dismiss, remaining);
  };
  const pause = () => {
    if (paused || lifetime === Infinity) return;
    paused = true;
    window.clearTimeout(timer);
    remaining = Math.max(0, remaining - (performance.now() - startedAt));
  };
  const resume = () => {
    if (!paused) return;
    paused = false;
    if (lifetime === Infinity) return;
    if (remaining <= 0) dismiss();
    else arm();
  };
  toast.addEventListener('pointerenter', pause);
  toast.addEventListener('pointerleave', resume);
  toast.addEventListener('focusin', pause);
  toast.addEventListener('focusout', resume);
  arm();
  return toastId;
}
