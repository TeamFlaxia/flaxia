import { t } from './i18n.js';
import { closeWithAnimation, getTabbableElements } from './modal-overlay.js';
import { registerModal } from './modal-state.js';

export interface PromptDialogOptions {
  /** `password` masks the input (passwords, recovery phrases). Default `text`. */
  inputType?: 'text' | 'password';
  /** Forwarded to the input's autocomplete attribute (e.g. `current-password`, `off`). */
  autocomplete?: string;
  /** Initial input value. */
  initialValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

let promptDialogId = 0;

/**
 * Single-line text prompt on the shared overlay stack (focus trap, Escape,
 * focus restore, scroll lock) — the prompt counterpart of createConfirmDialog.
 * Resolves with the entered value on confirm (possibly empty), or `null` on
 * cancel / Escape / backdrop click, mirroring the `window.prompt` semantics
 * it replaces without the native dialog's look and unmasked password entry.
 */
export function createPromptDialog(message: string, options: PromptDialogOptions = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const unregister = registerModal();
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    promptDialogId += 1;
    const labelId = 'prompt-dialog-label-' + String(promptDialogId);
    const inputId = 'prompt-dialog-input-' + String(promptDialogId);
    let closed = false;

    const overlay = document.createElement('div');
    overlay.className = 'fx-overlay fx-confirm-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'fx-dialog fx-confirm fx-prompt';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', labelId);
    dialog.tabIndex = -1;

    const labelEl = document.createElement('label');
    labelEl.id = labelId;
    labelEl.htmlFor = inputId;
    labelEl.className = 'fx-confirm__message fx-prompt__label';
    labelEl.textContent = message;

    const input = document.createElement('input');
    input.id = inputId;
    input.className = 'fx-prompt__input';
    input.type = options.inputType ?? 'text';
    input.value = options.initialValue ?? '';
    if (options.autocomplete) input.setAttribute('autocomplete', options.autocomplete);

    const buttonRow = document.createElement('div');
    buttonRow.className = 'fx-confirm__actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'fx-btn fx-btn--secondary';
    cancelBtn.textContent = options.cancelLabel ?? t('common.cancel') ?? 'Cancel';

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'fx-btn fx-btn--primary';
    confirmBtn.textContent = options.confirmLabel ?? t('common.confirm') ?? 'OK';

    const restoreFocus = () => {
      if (!previouslyFocused || previouslyFocused === document.body) return;
      if (!previouslyFocused.isConnected) return;
      previouslyFocused.focus({ preventScroll: true });
    };

    const handleKey = (e: KeyboardEvent) => {
      if (closed) return;
      if (!overlay.isConnected) {
        window.removeEventListener('keydown', handleKey);
        return;
      }
      const target = e.target;
      if (!(target instanceof Node) || !dialog.contains(target)) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        destroy(null);
        return;
      }
      if (e.key === 'Enter' && target === input) {
        e.preventDefault();
        destroy(input.value);
        return;
      }
      if (e.key !== 'Tab') return;

      const tabbables = getTabbableElements(dialog);
      if (tabbables.length === 0) {
        e.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }

      const first = tabbables[0];
      const last = tabbables[tabbables.length - 1];
      const active = document.activeElement;
      const activeIndex = active instanceof HTMLElement ? tabbables.indexOf(active) : -1;

      if (activeIndex === -1) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (!e.shiftKey && activeIndex === tabbables.length - 1) {
        e.preventDefault();
        first.focus();
        return;
      }
      if (e.shiftKey && activeIndex === 0) {
        e.preventDefault();
        last.focus();
      }
    };
    window.addEventListener('keydown', handleKey);

    function destroy(result: string | null) {
      if (closed) return;
      closed = true;
      window.removeEventListener('keydown', handleKey);
      unregister();
      resolve(result);
      closeWithAnimation(overlay, () => {
        const active = document.activeElement;
        if (!active || active === document.body || overlay.contains(active)) restoreFocus();
      });
    }

    cancelBtn.addEventListener('click', () => destroy(null));
    confirmBtn.addEventListener('click', () => destroy(input.value));

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) destroy(null);
    });

    buttonRow.appendChild(cancelBtn);
    buttonRow.appendChild(confirmBtn);
    dialog.appendChild(labelEl);
    dialog.appendChild(input);
    dialog.appendChild(buttonRow);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    input.focus({ preventScroll: true });
    input.select();
  });
}
