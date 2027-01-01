<script lang="ts">
import { type Snippet } from 'svelte';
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
   * Intercepts Escape while this dialog is topmost. Return true when the
   * callback consumed Escape (for example, a nested page going back) so the
   * dialog stays open.
   */
  onEscape?: () => boolean;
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
  onEscape,
  animate = true,
  class: className = '',
  bare = false,
  children,
}: Props = $props();

let dialogEl = $state<HTMLDivElement>();
let closing = $state(false);
let closeTimer = 0;

function finishClose(): void {
  window.clearTimeout(closeTimer);
  closeTimer = 0;
  closing = false;
  open = false;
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

// Scroll lock and Escape handling for as long as the dialog is shown. The
// shared modal stack calls onEscape only for the topmost modal, so a stacked
// confirm/prompt or command palette keeps Escape while it is on top.
$effect(() => {
  if (!open) return;
  const reg = registerModal({
    onEscape: () => {
      if (closing) return;
      if (onEscape?.() === true) return;
      if (!closeOnBackdrop) return;
      requestClose();
    },
  });
  return () => {
    reg.unregister();
    window.clearTimeout(closeTimer);
    closeTimer = 0;
  };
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
