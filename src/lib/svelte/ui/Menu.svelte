<script module lang="ts">
let menuPanelCounter = 0;

function nextMenuPanelId(): number {
  return ++menuPanelCounter;
}
</script>

<script lang="ts">
import { type Snippet, tick } from 'svelte';

export interface MenuItem {
  key: string;
  label: string;
  /** Inline SVG markup (from iconHtml-style helpers), rendered in the icon slot. */
  iconHtml?: string;
  /** When set, the item renders as menuitemradio with this checked state. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

interface Props {
  open?: boolean;
  items: MenuItem[];
  /** Accessible name for both the trigger and the panel. */
  label: string;
  /** Panel alignment against the trigger's left (start) or right (end) edge. */
  align?: 'start' | 'end';
  triggerClass?: string;
  triggerTitle?: string;
  panelClass?: string;
  itemClass?: string;
  /** Called when the trigger is clicked, in addition to toggling (e.g. pop feedback). */
  onTriggerClick?: () => void;
  triggerContent: Snippet;
}

let {
  open = $bindable(false),
  items,
  label,
  align = 'start',
  triggerClass = '',
  triggerTitle,
  panelClass = '',
  itemClass = '',
  onTriggerClick,
  triggerContent,
}: Props = $props();

let triggerEl = $state<HTMLButtonElement>();
let panelEl = $state<HTMLDivElement>();
let closing = $state(false);
let closeTimer = 0;
let menuLeft = $state(0);
let menuTop = $state(0);
let above = $state(false);

const panelId = `fx-menu-panel-${nextMenuPanelId()}`;

const EXIT_MS = 120;

function portalToBody(node: HTMLElement): { destroy(): void } {
  // Callers live inside transformed/contained cards; a fixed panel in there
  // would be positioned and clipped against the card instead of the trigger.
  document.body.appendChild(node);
  return {
    destroy() {
      node.remove();
    },
  };
}

function positionPanel(): void {
  if (!triggerEl || !panelEl) return;
  const triggerRect = triggerEl.getBoundingClientRect();
  // Fixed panels resolve horizontally against the initial containing block,
  // which `scrollbar-gutter: stable both-edges` insets from the viewport, while
  // getBoundingClientRect() is viewport-relative. Only the horizontal axis is
  // affected, and the root rect itself scrolls vertically, so keep `top`
  // viewport-relative and clamp vertically against the viewport.
  const originLeft = document.documentElement.getBoundingClientRect().left;
  // offsetWidth/offsetHeight ignore the entrance animation's scale transform,
  // which would otherwise make the measured panel smaller than it ends up.
  const menuWidth = panelEl.offsetWidth;
  const menuHeight = panelEl.offsetHeight;
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - menuWidth - margin);
  const maxTop = Math.max(margin, window.innerHeight - menuHeight - margin);
  const desiredLeft =
    (align === 'end' ? triggerRect.right - menuWidth : triggerRect.left) - originLeft;
  menuLeft = Math.min(Math.max(margin, desiredLeft), maxLeft);
  above = triggerRect.top >= menuHeight + margin * 2;
  const desiredTop = above ? triggerRect.top - menuHeight - 2 : triggerRect.bottom + 2;
  menuTop = Math.min(Math.max(margin, desiredTop), maxTop);
}

function finishClose(focusTrigger: boolean): void {
  window.clearTimeout(closeTimer);
  closeTimer = 0;
  closing = false;
  open = false;
  if (focusTrigger) triggerEl?.focus({ preventScroll: true });
}

function requestClose(focusTrigger = false): void {
  if (!open || closing) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    finishClose(focusTrigger);
    return;
  }
  closing = true;
  closeTimer = window.setTimeout(() => finishClose(focusTrigger), EXIT_MS);
}

/** Close and run an item action (used by item buttons). */
export function closeAndRun(item: MenuItem): void {
  requestClose(false);
  item.onSelect();
}

async function toggle(event: MouseEvent): Promise<void> {
  event.stopPropagation();
  onTriggerClick?.();
  if (open) {
    requestClose(false);
    return;
  }
  window.clearTimeout(closeTimer);
  closeTimer = 0;
  closing = false;
  if (triggerEl) {
    const triggerRect = triggerEl.getBoundingClientRect();
    const originLeft = document.documentElement.getBoundingClientRect().left;
    menuLeft = Math.max(8, triggerRect.left - originLeft);
    menuTop = triggerRect.bottom + 2;
  }
  open = true;
  await tick();
  positionPanel();
  panelEl?.querySelector<HTMLButtonElement>('[data-menu-item]')?.focus({ preventScroll: true });
}

function menuItems(): HTMLButtonElement[] {
  if (!panelEl) return [];
  return Array.from(panelEl.querySelectorAll<HTMLButtonElement>('[data-menu-item]:not(:disabled)'));
}

function onPanelKeydown(event: KeyboardEvent): void {
  const buttons = menuItems();
  if (buttons.length === 0) return;
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const dir = event.key === 'ArrowDown' ? 1 : -1;
    const next = buttons[(current + dir + buttons.length) % buttons.length];
    next?.focus({ preventScroll: true });
  } else if (event.key === 'Home') {
    event.preventDefault();
    buttons[0]?.focus({ preventScroll: true });
  } else if (event.key === 'End') {
    event.preventDefault();
    buttons[buttons.length - 1]?.focus({ preventScroll: true });
  }
}

// Outside-click, Escape/Tab, and reflow tracking while open.
$effect(() => {
  if (!open) return;

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (triggerEl?.contains(target) || panelEl?.contains(target)) return;
    requestClose(false);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      requestClose(true);
    } else if (event.key === 'Tab') {
      // Let Tab continue from the trigger instead of the portaled panel.
      requestClose(false);
      triggerEl?.focus({ preventScroll: true });
    }
  };

  const onReflow = () => positionPanel();

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onReflow);
  window.addEventListener('scroll', onReflow, true);

  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', onReflow);
    window.removeEventListener('scroll', onReflow, true);
    window.clearTimeout(closeTimer);
    closeTimer = 0;
  };
});
</script>

<button
  bind:this={triggerEl}
  type="button"
  class={triggerClass}
  aria-label={label}
  title={triggerTitle ?? label}
  aria-haspopup="menu"
  aria-expanded={open}
  aria-controls={panelId}
  onclick={toggle}
>
  {@render triggerContent()}
</button>

{#if open || closing}
  <div
    bind:this={panelEl}
    use:portalToBody
    id={panelId}
    class={`fx-menu-panel ${panelClass}`.trim()}
    class:is-closing={closing}
    data-side={above ? 'top' : 'bottom'}
    data-align={align}
    role="menu"
    aria-label={label}
    style="left: {menuLeft}px; top: {menuTop}px;"
    onkeydown={onPanelKeydown}
  >
    {#each items as item (item.key)}
      <button
        type="button"
        class={`fx-menu-item ${itemClass}`.trim()}
        data-menu-item
        data-danger={item.danger || undefined}
        role={item.checked !== undefined ? 'menuitemradio' : 'menuitem'}
        aria-checked={item.checked !== undefined ? item.checked : undefined}
        aria-disabled={item.disabled || undefined}
        disabled={item.disabled}
        onclick={(event) => {
          event.stopPropagation();
          closeAndRun(item);
        }}
      >
        {#if item.iconHtml}
          <span class="fx-menu-item__icon" aria-hidden="true">{@html item.iconHtml}</span>
        {/if}
        <span class="fx-menu-item__label">{item.label}</span>
        {#if item.checked}
          <span class="fx-menu-item__check" aria-hidden="true">✓</span>
        {/if}
      </button>
    {/each}
  </div>
{/if}
