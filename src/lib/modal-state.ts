let modalCount = 0;
let scrollY = 0;
let nextToken = 0;
/** Registered modals in open order; the last entry owns Escape. */
const stack: StackEntry[] = [];
let escapeListenerInstalled = false;

interface StackEntry {
  token: number;
  onEscape?: () => void;
}

export interface ModalRegistration {
  /** Token identifying this registration in the modal stack. */
  token: number;
  /** True while this modal is the most recently registered still-open modal. */
  isTopmost(): boolean;
  /** Idempotent release of the modal and its stack slot. */
  unregister(): void;
}

export interface ModalOptions {
  /** Runs once for Escape when this modal is the topmost registration. */
  onEscape?: () => void;
}

function hasDom(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

export function isModalOpen(): boolean {
  return modalCount > 0;
}

/** How many modals are registered. */
export function getModalCount(): number {
  return modalCount;
}

/** True when `token` is the most recently registered still-open modal. */
export function isTopmostModal(token?: number): boolean {
  return token !== undefined && stack.length > 0 && stack[stack.length - 1]?.token === token;
}

/**
 * Invokes Escape on the topmost modal when it registered a handler. Returns
 * true when a handler ran. Lower entries never receive an Escape that the
 * topmost modal did not handle.
 */
export function consumeModalEscape(): boolean {
  const top = stack[stack.length - 1];
  if (!top?.onEscape) return false;
  top.onEscape();
  return true;
}

function onEscapeKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing) return;
  if (event.defaultPrevented) return;
  const top = stack[stack.length - 1];
  if (!top?.onEscape) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  consumeModalEscape();
}

function installEscapeListener(): void {
  if (!hasDom() || escapeListenerInstalled || typeof window.addEventListener !== 'function') return;
  window.addEventListener('keydown', onEscapeKeydown, true);
  escapeListenerInstalled = true;
}

function removeEscapeListener(): void {
  if (!hasDom() || !escapeListenerInstalled || typeof window.removeEventListener !== 'function') return;
  window.removeEventListener('keydown', onEscapeKeydown, true);
  escapeListenerInstalled = false;
}

function lockScroll(): void {
  document.body.style.overflow = 'hidden';
  document.body.style.position = 'fixed';
  document.body.style.top = `-${scrollY}px`;
  document.body.style.width = '100%';
}

function unlockScroll(): void {
  document.body.style.overflow = '';
  document.body.style.position = '';
  document.body.style.top = '';
  document.body.style.width = '';
  window.scrollTo(0, scrollY);
}

function dispatchChange(): void {
  window.dispatchEvent(new CustomEvent('modalchange', { detail: { open: modalCount > 0 } }));
}

export function registerModal(options: ModalOptions = {}): ModalRegistration {
  nextToken += 1;
  const token = nextToken;
  const wasClosed = modalCount === 0;
  if (wasClosed && hasDom()) {
    scrollY = window.scrollY;
  }
  stack.push({ token, onEscape: options.onEscape });
  modalCount = stack.length;
  if (wasClosed && hasDom()) {
    lockScroll();
  }
  installEscapeListener();
  if (hasDom()) dispatchChange();

  let active = true;
  const unregister = () => {
    if (!active) return;
    active = false;
    const index = stack.findIndex((entry) => entry.token === token);
    if (index >= 0) stack.splice(index, 1);
    modalCount = stack.length;
    if (modalCount === 0) {
      removeEscapeListener();
      if (hasDom()) unlockScroll();
    }
    if (hasDom()) dispatchChange();
  };

  return {
    token,
    isTopmost: () => active && isTopmostModal(token),
    unregister,
  };
}
