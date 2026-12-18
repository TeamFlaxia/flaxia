<script module lang="ts">
let nextActionDropdownId = 0;

export function nextPostActionsDropdownId(): number {
  return ++nextActionDropdownId;
}
</script>

<script lang="ts">
import { onDestroy, tick } from 'svelte';
import type { PostActionsProps } from '../../../shared/types/post.ts';
import { openStampPicker } from '../../components/StampPicker.ts';
import { formatCount } from '../format.ts';
import { t } from '../i18n.ts';
import type { IconName } from '../icons.ts';
import { iconHtml } from '../post/icon-html.ts';

type ActionPop = 'fresh' | 'bookmark' | 'reload';

type ActionButtonType = 'fresh' | 'bookmark' | 'reply' | 'reload' | 'share' | 'impressions' | 'quote';

let props: PostActionsProps = $props();

/**
 * Fallback for clearing the pop classes. The longest pop animation is
 * reload-spin at 240ms, so 300ms always outlives it even when
 * prefers-reduced-motion collapses the animation.
 */
const POP_FALLBACK_MS = 300;

let triggerEl = $state<HTMLButtonElement>();
let menuEl = $state<HTMLDivElement>();
let dropdownOpen = $state(false);
let dropdownClosing = $state(false);
let menuLeft = $state(0);
let menuTop = $state(0);
let poppingAction = $state<ActionPop | null>(null);
let poppingReaction = $state<string | null>(null);
let poppingActionTimer = 0;
let poppingReactionTimer = 0;

function popAction(action: ActionPop): void {
  poppingAction = action;
  window.clearTimeout(poppingActionTimer);
  poppingActionTimer = window.setTimeout(() => {
    if (poppingAction === action) poppingAction = null;
  }, POP_FALLBACK_MS);
}

function popReaction(emoji: string): void {
  poppingReaction = emoji;
  window.clearTimeout(poppingReactionTimer);
  poppingReactionTimer = window.setTimeout(() => {
    if (poppingReaction === emoji) poppingReaction = null;
  }, POP_FALLBACK_MS);
}

onDestroy(() => {
  if (typeof window === 'undefined') return;
  window.clearTimeout(poppingActionTimer);
  window.clearTimeout(poppingReactionTimer);
});

const dropdownId = `post-action-dropdown-${nextPostActionsDropdownId()}`;

const menuActions = $derived<Array<{ key: string; label: string; iconName: IconName; onClick: () => void }>>([
  {
    key: 'reload',
    label: t('post_actions.reload'),
    iconName: 'reload',
    onClick: () => {
      if (!props.isReloaded) popAction('reload');
      props.onReloadToggle();
    },
  },
  { key: 'quote', label: t('post_actions.quote'), iconName: 'quote', onClick: () => props.onQuote?.() },
  { key: 'share', label: t('post_actions.share'), iconName: 'share', onClick: () => props.onShare?.() },
]);

function getIconNameForType(type: ActionButtonType): IconName {
  switch (type) {
    case 'fresh':
      return 'fresh';
    case 'bookmark':
      return 'bookmark';
    case 'reply':
      return 'reply';
    case 'reload':
      return 'reload';
    case 'share':
      return 'share';
    case 'impressions':
      return 'impressions';
    case 'quote':
      return 'quote';
    default:
      return 'share';
  }
}

function buttonClass(type: ActionButtonType, active = false, extra = ''): string {
  return `action-button action-button--${type}${active ? ' action-button--active' : ''}${extra ? ` ${extra}` : ''}`;
}

function buttonLabel(type: ActionButtonType): string {
  if (type === 'fresh') return t('post_actions.fresh');
  if (type === 'reload') return t('post_actions.reload');
  return t('post_actions.aria_label', { type });
}

function toggleReaction(emoji: string): void {
  props.onReactionToggle(emoji);
}

/**
 * Move the menu to <body>. `.post-card` is transformed and paint-contained, so
 * a `position: fixed` menu inside it is positioned against the card and clipped
 * to it instead of appearing next to its trigger.
 */
function portalToBody(node: HTMLElement): { destroy(): void } {
  document.body.appendChild(node);
  return {
    destroy() {
      node.remove();
    },
  };
}

function positionDropdown(): void {
  if (!triggerEl || !menuEl) return;

  const triggerRect = triggerEl.getBoundingClientRect();
  // offsetWidth/offsetHeight ignore the entrance animation's scale transform,
  // which would otherwise make the measured menu smaller than it ends up.
  const menuWidth = menuEl.offsetWidth;
  const menuHeight = menuEl.offsetHeight;
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - menuWidth - margin);
  const maxTop = Math.max(margin, window.innerHeight - menuHeight - margin);
  menuLeft = Math.min(Math.max(margin, triggerRect.left), maxLeft);
  const openAbove = triggerRect.top >= menuHeight + margin * 2;
  const desiredTop = openAbove ? triggerRect.top - menuHeight - 2 : triggerRect.bottom + 2;
  menuTop = Math.min(Math.max(margin, desiredTop), maxTop);
}

async function toggleDropdown(event: MouseEvent): Promise<void> {
  event.stopPropagation();
  if (dropdownOpen) {
    closeDropdown();
    return;
  }
  dropdownOpen = true;
  await tick();
  positionDropdown();
  menuEl?.querySelector<HTMLButtonElement>('.post-action-dropdown-item')?.focus({ preventScroll: true });
}

function closeDropdown(focusTrigger = false): void {
  if (!dropdownOpen || dropdownClosing) return;
  const finish = () => {
    dropdownOpen = false;
    dropdownClosing = false;
    if (focusTrigger) triggerEl?.focus();
  };
  // Let the exit animation play before the menu leaves the DOM.
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    dropdownClosing = true;
    window.setTimeout(finish, 100);
    return;
  }
  finish();
}

function runMenuAction(action: { onClick: () => void }): void {
  closeDropdown();
  action.onClick();
}

$effect(() => {
  if (!dropdownOpen) return;

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (triggerEl?.contains(target) || menuEl?.contains(target)) return;
    closeDropdown();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    closeDropdown(true);
  };

  const onReflow = () => positionDropdown();

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onReflow);
  window.addEventListener('scroll', onReflow, true);

  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', onReflow);
    window.removeEventListener('scroll', onReflow, true);
  };
});
</script>

<div class="post-actions">
  <div class="post-actions-left">
    <button
      type="button"
      class={buttonClass('fresh', props.isFreshed, poppingAction === 'fresh' ? 'is-popping' : '')}
      aria-label={buttonLabel('fresh')}
      title={buttonLabel('fresh')}
      aria-pressed={String(props.isFreshed)}
      onclick={() => {
        if (!props.isFreshed) popAction('fresh');
        props.onFreshToggle();
      }}
    >
      <span class="action-icon">{@html iconHtml(getIconNameForType('fresh'))}</span>
      <span class="action-count">{formatCount(props.freshCount)}</span>
    </button>

    <button
      type="button"
      class={buttonClass('reply')}
      aria-label={buttonLabel('reply')}
      title={buttonLabel('reply')}
      onclick={() => props.onReplyToggle()}
    >
      <span class="action-icon">{@html iconHtml(getIconNameForType('reply'))}</span>
      <span class="action-count">{formatCount(props.replyCount)}</span>
    </button>

    <div class="post-action-dropdown">
      <button
        bind:this={triggerEl}
        type="button"
        class={buttonClass('reload', props.isReloaded, poppingAction === 'reload' ? 'is-popping' : '')}
        aria-label={t('post_actions.more_actions')}
        title={t('post_actions.more_actions')}
        aria-expanded={dropdownOpen}
        aria-controls={dropdownId}
        onclick={toggleDropdown}
      >
        <span class="action-icon">{@html iconHtml(getIconNameForType('reload'))}</span>
        <span class="action-count">{formatCount(props.reloadCount)}</span>
      </button>

      {#if dropdownOpen}
        <div
          bind:this={menuEl}
          use:portalToBody
          id={dropdownId}
          class="post-action-dropdown-menu"
          class:is-closing={dropdownClosing}
          role="group"
          aria-label={t('post_actions.more_actions')}
          style="left: {menuLeft}px; top: {menuTop}px;"
        >
          {#each menuActions as action (action.key)}
            <button
              type="button"
              class="post-action-dropdown-item"
              style="display: flex; align-items: center; gap: 0.5rem;"
              onclick={(event) => {
                event.stopPropagation();
                runMenuAction(action);
              }}
            >
              <span class="post-action-dropdown-icon">{@html iconHtml(action.iconName)}</span>
              <span class="post-action-dropdown-label">{action.label}</span>
            </button>
          {/each}
        </div>
      {/if}
    </div>
  </div>

  <div class="post-actions-right">
    <button
      type="button"
      class={buttonClass('bookmark', props.isBookmarked, poppingAction === 'bookmark' ? 'is-popping' : '')}
      aria-label={buttonLabel('bookmark')}
      title={buttonLabel('bookmark')}
      aria-pressed={String(props.isBookmarked)}
      onclick={() => {
        if (!props.isBookmarked) popAction('bookmark');
        props.onBookmarkToggle();
      }}
    >
      <span class="action-icon">{@html iconHtml(getIconNameForType('bookmark'))}</span>
    </button>

    <button
      type="button"
      class={buttonClass('impressions')}
      aria-label={buttonLabel('impressions')}
      title={buttonLabel('impressions')}
      onclick={(event) => event.stopPropagation()}
    >
      <span class="action-icon">{@html iconHtml(getIconNameForType('impressions'))}</span>
      <span class="action-count">{formatCount(props.impressions)}</span>
    </button>
  </div>

  <div class="post-reactions">
    {#each props.reactions as reaction (reaction.emoji)}
      <button
        type="button"
        class="post-reaction-chip"
        class:reacted={reaction.reacted}
        class:is-popping={poppingReaction === reaction.emoji}
        data-emoji={reaction.emoji}
        aria-pressed={String(reaction.reacted)}
        onclick={(event) => {
          event.stopPropagation();
          if (!reaction.reacted) popReaction(reaction.emoji);
          toggleReaction(reaction.emoji);
        }}
      >
        <span class="post-reaction-emoji">
          {#if reaction.stamp_url}
            <img
              src={reaction.stamp_url}
              alt={reaction.emoji}
              style="width: 1.2em; height: 1.2em; vertical-align: -0.2em;"
            />
          {:else}
            {reaction.emoji}
          {/if}
        </span>
        <span class="post-reaction-count">{reaction.count}</span>
      </button>
    {/each}

    <button
      type="button"
      class="post-reaction-add"
      aria-label={t('post.reactions_add')}
      title={t('post.reactions_add')}
      onclick={(event) => {
        event.stopPropagation();
        const anchor = event.currentTarget as HTMLButtonElement;
        openStampPicker(anchor, { onSelect: (emoji: string) => toggleReaction(emoji) });
      }}
    >
      <span class="post-reaction-add-icon">{@html iconHtml('smile-plus')}</span>
    </button>
  </div>
</div>
