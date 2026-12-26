<script lang="ts">
import { type Snippet, tick, untrack } from 'svelte';
import { getTabbableElements } from '../../modal-overlay.ts';
import { registerModal } from '../../modal-state.ts';

interface Props {
  /** Controlled visibility. Mount-and-destroy parents can leave this at the default (true). */
  open?: boolean;
  /** Called after the exit animation, when the dialog has closed. */
  onClose?: () => void;
  /** Id of the element labelling the dialog (usually the visible heading). */
  labelledBy?: string;
  /** Accessible name when there is no labelledBy element. */
  ariaLabel?: string;
  /** Backdrop click and Escape close the dialog. Default true. */
  closeOnBackdrop?: boolean;
  /** When set and returning false, close requests are refused (e.g. while submitting). */
  canClose?: () => boolean;
  /**
   * Set false for keyboard-initiated surfaces (command palette): surfaces
   * opened hundreds of times a day must not animate.
   */
  animate?: boolean;
  class?: string;
  /** Drops the card chrome (padding/border/shadow) when the child brings its own panel. */
  bare?: boolean;
  children: Snippet<[{ close: () => void }]>;
}

let {
  open = $bindable(true),
  onClose,
  labelledBy,
  ariaLabel,
  closeOnBackdrop = true,
  canClose,
  animate = true,
  class: className = '',
  bare = false,
  children,
}: Props = $props();

let dialogEl = $state<HTMLDivElement>();
let closing = $state(false);
let closeTimer = 0;
let previouslyFocused: HTMLElement | null = null;

function restoreFocus(): void {
  if (!previouslyFocused || previouslyFocused === document.body) return;
  if (!previouslyFocused.isConnected) return;
  previouslyFocused.focus({ preventScroll: true });
}

function finishClose(): void {
  window.clearTimeout(closeTimer);
  closeTimer = 0;
  closing = false;
  open = false;
  const restore = previouslyFocused;
  previouslyFocused = null;
  if (restore?.isConnected) restore.focus({ preventScroll: true });
  onClose?.();
}

function requestClose(): void {
  if (closing || !open) return;
  if (canClose && !canClose()) return;
  if (!animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    finishClose();
    return;
  }
  closing = true;
  // The exit animation is 100ms (fx-dialog-out); 120ms always outlives it.
  closeTimer = window.setTimeout(finishClose, 120);
}

// Scroll lock + focus capture for as long as the dialog is shown.
$effect(() => {
  if (!open) return;
  previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const unregister = registerModal();
  return () => {
    unregister();
    window.clearTimeout(closeTimer);
    closeTimer = 0;
  };
});

// Initial focus, Escape, and the Tab trap. Only the dialog that owns focus
// reacts, so a stacked confirm/prompt dialog keeps its own Escape handling.
$effect(() => {
  if (!open || closing) return;
  untrack(() => {
    void tick().then(() => {
      if (!dialogEl?.isConnected) return;
      const target =
        dialogEl.querySelector<HTMLElement>('[data-autofocus]') ?? getTabbableElements(dialogEl)[0] ?? dialogEl;
      target.focus({ preventScroll: true });
    });
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (closing) return;
    const target = event.target;
    if (!(target instanceof Node) || !dialogEl?.contains(target)) return;
    if (event.key === 'Escape') {
      if (!closeOnBackdrop) return;
      event.preventDefault();
      requestClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const tabbables = dialogEl ? getTabbableElements(dialogEl) : [];
    if (tabbables.length === 0) {
      event.preventDefault();
      dialogEl?.focus({ preventScroll: true });
      return;
    }
    const first = tabbables[0];
    const last = tabbables[tabbables.length - 1];
    const active = document.activeElement;
    const activeIndex = active instanceof HTMLElement ? tabbables.indexOf(active) : -1;
    if (activeIndex === -1) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
    if (!event.shiftKey && activeIndex === tabbables.length - 1) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (event.shiftKey && activeIndex === 0) {
      event.preventDefault();
      last.focus();
    }
  };

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
});

/** Programmatic close for bind:this callers (script-side actions like submit-success). */
export function close(): void {
  requestClose();
}

function onOverlayClick(event: MouseEvent): void {
  if (!closeOnBackdrop) return;
  if (event.target === event.currentTarget) requestClose();
}
</script>

{#if open || closing}
  <!-- svelte-ignore a11y_click_events_have_key_events: backdrop click is a pointer enhancement; keys are handled globally above -->
  <div
    class="fx-overlay fx-dialog-overlay"
    class:is-closing={closing}
    class:fx-no-anim={!animate}
    onclick={onOverlayClick}
  >
    <div
      bind:this={dialogEl}
      class={`fx-dialog ${bare ? 'fx-dialog--bare' : ''} ${className}`.trim()}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : ariaLabel}
      tabindex="-1"
    >
      {@render children({ close: requestClose })}
    </div>
  </div>
{/if}

<style>
  .fx-no-anim,
  .fx-no-anim .fx-dialog {
    animation: none;
  }

  .fx-dialog--bare {
    padding: 0;
    border: none;
    background: none;
    box-shadow: none;
    overflow: visible;
    max-height: none;
  }
</style>
