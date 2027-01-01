import { t } from './i18n.js';
import { closeWithAnimation } from './modal-overlay.js';
import { registerModal } from './modal-state.js';

export interface ConfirmDialogOptions {
  /** Optional heading used as the accessible name (rendered visually hidden). */
  title?: string;
  /** Focus the cancel button first; prefer this for destructive actions. */
  destructive?: boolean;
}

let confirmDialogId = 0;

export function createConfirmDialog(message: string, options: ConfirmDialogOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    let registration: ReturnType<typeof registerModal> | null = null;
    confirmDialogId += 1;
    const titleId = 'confirm-dialog-title-' + String(confirmDialogId);
    const messageId = 'confirm-dialog-message-' + String(confirmDialogId);
    let closed = false;

    const overlay = document.createElement('div');
    overlay.className = 'fx-overlay fx-confirm-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'fx-dialog fx-confirm';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    if (options.destructive) dialog.dataset.destructive = 'true';

    if (options.title) {
      const titleEl = document.createElement('h2');
      titleEl.id = titleId;
      titleEl.className = 'fx-visually-hidden';
      titleEl.textContent = options.title;
      dialog.appendChild(titleEl);
      dialog.setAttribute('aria-labelledby', titleId);
      dialog.setAttribute('aria-describedby', messageId);
    } else {
      // No heading is available: the message doubles as the dialog's name.
      // aria-describedby is skipped here so screen readers do not read it twice.
      dialog.setAttribute('aria-labelledby', messageId);
    }

    // shadcn alert-dialog: title/description only, no icon burst.
    const messageEl = document.createElement('p');
    messageEl.id = messageId;
    messageEl.className = 'fx-confirm__message';
    messageEl.textContent = message;
    dialog.appendChild(messageEl);

    const buttonRow = document.createElement('div');
    buttonRow.className = 'fx-confirm__actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'fx-btn fx-btn--secondary';
    cancelBtn.textContent = t('common.cancel') || 'Cancel';

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'fx-btn fx-btn--primary';
    confirmBtn.textContent = t('common.confirm') || 'OK';

    const handleKey = (e: KeyboardEvent) => {
      if (closed) return;
      if (!overlay.isConnected) {
        window.removeEventListener('keydown', handleKey);
        return;
      }
      // Ignore other keys typed outside this dialog (a stacked modal keeps its
      // own focus).
      const target = e.target;
      if (!(target instanceof Node) || !dialog.contains(target)) return;
      if (e.key === 'Enter') {
        // Buttons activate natively; only confirm when the event is elsewhere in the dialog.
        if (target instanceof HTMLButtonElement) return;
        e.preventDefault();
        destroy(true);
      }
    };
    window.addEventListener('keydown', handleKey);

    function destroy(result: boolean) {
      if (closed) return;
      closed = true;
      window.removeEventListener('keydown', handleKey);
      registration?.unregister();
      registration = null;
      // Resolve first so the caller's next step is not held up by the exit
      // animation; the overlay itself is removed once the animation ends.
      resolve(result);
      closeWithAnimation(overlay, () => {});
    }

    registration = registerModal({ onEscape: () => destroy(false) });

    cancelBtn.addEventListener('click', () => destroy(false));
    confirmBtn.addEventListener('click', () => destroy(true));

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) destroy(false);
    });

    buttonRow.appendChild(cancelBtn);
    buttonRow.appendChild(confirmBtn);
    dialog.appendChild(buttonRow);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
  });
}
