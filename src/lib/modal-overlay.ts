import { registerModal } from './modal-state.js';

export interface ModalOverlayOptions {
  /** Accessible name for the dialog (aria-label). */
  label?: string;
  /** Id of an element that labels the dialog (aria-labelledby). */
  labelledBy?: string;
}

export interface ModalOverlay {
  overlay: HTMLDivElement;
  dialog: HTMLDivElement;
  unregister: () => void;
  close: () => void;
}

/** Matches the exit animation in overlays.css (100ms, v5 calm motion). */
const EXIT_DURATION_MS = 100;
/** Safety net for animationend never firing (background tab, skipped frame). */
const EXIT_TIMEOUT_MS = EXIT_DURATION_MS + 80;

let dialogTitleId = 0;

function prefersReducedMotion(): boolean {
  if (typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Runs the shared overlay exit animation and then calls done().
 *
 * Every overlay surface (modal, confirm, share, image lightbox) leaves with the
 * same 100ms fade + scale, so they share this helper instead of each copying
 * the timing. Reduced motion removes immediately: the foundation reset would
 * collapse the animation anyway and waiting would only delay the cleanup.
 */
export function closeWithAnimation(overlay: HTMLElement, done: () => void): void {
  if (overlay.classList.contains('is-closing')) return;
  if (prefersReducedMotion()) {
    overlay.remove();
    done();
    return;
  }

  let finished = false;
  let timer = 0;
  const finish = () => {
    if (finished) return;
    finished = true;
    overlay.removeEventListener('animationend', onAnimationEnd);
    window.clearTimeout(timer);
    overlay.remove();
    done();
  };
  const onAnimationEnd = (event: AnimationEvent) => {
    // Nested content (images, toasts) also animates; only the root counts.
    if (event.target === overlay) finish();
  };

  overlay.classList.add('is-closing');
  overlay.addEventListener('animationend', onAnimationEnd);
  // Custom overlays have no shared exit keyframes; give them a WAAPI fade so
  // `animated: true` still means an exit instead of an instant removal.
  if (getComputedStyle(overlay).animationName === 'none') {
    overlay
      .animate([{ opacity: 1 }, { opacity: 0 }], { duration: EXIT_DURATION_MS, easing: 'ease-in' })
      .finished.then(finish)
      .catch(() => finish());
  }
  timer = window.setTimeout(finish, EXIT_TIMEOUT_MS);
}

export function createModalOverlay(dialogMaxWidth = '420px', options: ModalOverlayOptions = {}): ModalOverlay {
  let closed = false;
  let registration: ReturnType<typeof registerModal> | null = null;

  const overlay = document.createElement('div');
  overlay.className = 'fx-overlay';

  const dialog = document.createElement('div');
  dialog.className = 'fx-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.style.setProperty('--fx-dialog-max-width', dialogMaxWidth);
  if (options.label) dialog.setAttribute('aria-label', options.label);
  if (options.labelledBy) dialog.setAttribute('aria-labelledby', options.labelledBy);

  overlay.appendChild(dialog);

  function close(): void {
    if (closed) return;
    closed = true;
    registration?.unregister();
    registration = null;
    closeWithAnimation(overlay, () => {});
  }

  registration = registerModal({ onEscape: close });

  // Callers build their content after this function returns, so pick up the
  // dialog title (if any) as the accessible name once the overlay is mounted.
  const labelFromHeading = () => {
    if (dialog.hasAttribute('aria-label') || dialog.hasAttribute('aria-labelledby')) return;
    const heading = dialog.querySelector<HTMLElement>('h1, h2, h3, h4, h5, h6');
    if (!heading) return;
    if (!heading.id) {
      dialogTitleId += 1;
      heading.id = 'flaxia-dialog-title-' + String(dialogTitleId);
    }
    dialog.setAttribute('aria-labelledby', heading.id);
  };

  // Call sites mount the overlay right after creating it, so wait for the
  // current task to finish before labelling the dialog.
  queueMicrotask(() => {
    if (closed || !overlay.isConnected) {
      if (!closed) requestAnimationFrame(() => labelFromHeading());
      return;
    }
    labelFromHeading();
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  return { overlay, dialog, unregister: () => registration?.unregister(), close };
}

export interface MenuItemConfig {
  label: string;
  danger?: boolean;
  onClick: () => void;
}

export function createMenuItem(config: MenuItemConfig): HTMLButtonElement {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'fx-menu-item';
  if (config.danger) item.dataset.danger = 'true';
  item.textContent = config.label;
  item.addEventListener('click', (e) => {
    e.stopPropagation();
    config.onClick();
  });
  return item;
}
