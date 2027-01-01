import { closeWithAnimation } from '../modal-overlay.js';
import { registerModal } from '../modal-state.js';

export interface ModalBehaviorOptions {
  overlay: HTMLElement;
  dialog: HTMLElement;
  /** Runs when the dialog closes normally (the adapter unmounts the view). */
  onClose: () => void;
  /** Return false to temporarily block closing (upload in flight). */
  canClose?: () => boolean;
  /** Run the shared overlay exit animation before closing. */
  animated?: boolean;
}

export interface ModalBehavior {
  /** Close the dialog; `after` replaces `onClose` for the quote-share path. */
  close: (after?: () => void) => void;
  /** Called from the component's teardown; releases the modal registration. */
  destroy: () => void;
}

/**
 * Shared dialog behaviour for the Svelte modals: modal registration and
 * Escape/stacking rules. The markup lives in Svelte; this keeps the stacking
 * contract identical to the legacy factories without constructing any DOM.
 */
export function attachModalBehavior(options: ModalBehaviorOptions): ModalBehavior {
  let closed = false;
  let registration: ReturnType<typeof registerModal> | null = null;

  const teardown = () => {
    registration?.unregister();
    registration = null;
  };

  const finish = (after?: () => void) => {
    if (after) {
      after();
      return;
    }
    options.onClose();
  };

  function close(after?: () => void): void {
    if (closed) return;
    if (options.canClose && !options.canClose()) return;
    closed = true;
    teardown();
    if (options.animated) {
      closeWithAnimation(options.overlay, () => finish(after));
    } else {
      finish(after);
    }
  }

  registration = registerModal({ onEscape: () => close() });

  return {
    close,
    destroy: () => {
      if (closed) return;
      closed = true;
      teardown();
    },
  };
}
