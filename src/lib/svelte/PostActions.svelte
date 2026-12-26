<script lang="ts">
import { onDestroy } from 'svelte';
import type { PostActionsProps } from '../../../shared/types/post.ts';
import { openStampPicker } from '../../components/StampPicker.ts';
import { formatCount } from '../format.ts';
import { t } from '../i18n.ts';
import type { IconName } from '../icons.ts';
import { iconHtml } from '../post/icon-html.ts';
import Menu, { type MenuItem } from './ui/Menu.svelte';

type ActionPop = 'fresh' | 'bookmark' | 'reload';

type ActionButtonType = 'fresh' | 'bookmark' | 'reply' | 'reload' | 'share' | 'impressions' | 'quote';

let props: PostActionsProps = $props();

/**
 * Fallback for clearing the pop classes. The longest pop animation is
 * reload-spin at 240ms, so 300ms always outlives it even when
 * prefers-reduced-motion collapses the animation.
 */
const POP_FALLBACK_MS = 300;

let menuOpen = $state(false);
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

const menuItems: MenuItem[] = $derived(
  menuActions.map((action) => ({
    key: action.key,
    label: action.label,
    iconHtml: iconHtml(action.iconName),
    onSelect: action.onClick,
  })),
);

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
      <Menu
        bind:open={menuOpen}
        label={t('post_actions.more_actions')}
        items={menuItems}
        panelClass="post-action-dropdown-menu"
        itemClass="post-action-dropdown-item"
        triggerClass={buttonClass('reload', props.isReloaded, poppingAction === 'reload' ? 'is-popping' : '')}
        onTriggerClick={() => {
          if (!menuOpen && !props.isReloaded) popAction('reload');
        }}
      >
        {#snippet triggerContent()}
          <span class="action-icon">{@html iconHtml(getIconNameForType('reload'))}</span>
          <span class="action-count">{formatCount(props.reloadCount)}</span>
        {/snippet}
      </Menu>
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
