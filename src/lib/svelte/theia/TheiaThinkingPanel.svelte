<script lang="ts">
// A single collapsible thinking-timeline card: muted header with a rotating
// chevron, concise tool/step/done rows connected by a subtle vertical line.
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import type { TheiaThinkItem } from '../../theia/thinking-timeline.ts';

let {
  items,
  running = false,
  durationMs = null,
  defaultOpen = false,
  title,
}: {
  items: TheiaThinkItem[];
  running?: boolean;
  durationMs?: number | null;
  defaultOpen?: boolean;
  title?: string;
} = $props();

let open = $state(defaultOpen);

function formatSeconds(ms: number): string {
  return String(Math.max(1, Math.round(ms / 1000)));
}

const heading = $derived.by(() => {
  if (title) return title;
  if (running) return $translate('theia.thinking');
  if (typeof durationMs === 'number' && durationMs > 0) {
    return $translate('theia.thinking_worked', { seconds: formatSeconds(durationMs) });
  }
  return $translate('theia.thinking_tools');
});
</script>

<div class="theia-think" class:theia-think--running={running}>
  <button
    type="button"
    class="theia-think__head"
    aria-expanded={open}
    onclick={() => (open = !open)}
  >
    <span class="theia-think__chevron" aria-hidden="true">
      <svg viewBox="0 0 16 16" width="14" height="14">
        <path
          d="M6 4 10 8 6 12"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </span>
    <span class="theia-think__title">{heading}</span>
  </button>
  {#if open && items.length > 0}
    <ol class="theia-think__list">
      {#each items as item (item.key)}
        <li class="theia-think__item" data-kind={item.kind} data-status={item.status ?? 'ok'}>
          <span class="theia-think__node" aria-hidden="true">
            {#if item.kind === 'tool'}
              {@html iconMarkup('wrench', { width: '14', height: '14' })}
            {:else if item.kind === 'approval'}
              {@html iconMarkup('shield', { width: '14', height: '14' })}
            {:else if item.kind === 'done'}
              <svg class="theia-think__check" viewBox="0 0 16 16" width="16" height="16">
                <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.3" />
                <path
                  d="M5.2 8.1 7.2 10.1 10.8 5.9"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.4"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            {:else}
              <span class="theia-think__dot"></span>
            {/if}
          </span>
          <span class="theia-think__label">{$translate(item.labelKey, item.params)}</span>
        </li>
      {/each}
    </ol>
  {/if}
</div>

<style>
  .theia-think {
    --theia-think-node: 24px;
    width: min(100%, 540px);
    box-sizing: border-box;
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--bg-elevated);
    padding: 4px 10px 6px;
    font-family: var(--font-sans);
  }
  .theia-think__head {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    box-sizing: border-box;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--text-secondary);
    padding: 4px 2px;
    font: inherit;
    font-size: 0.82rem;
    font-weight: 600;
    line-height: 1.3;
    text-align: left;
    cursor: pointer;
    transition: color var(--duration-fast) var(--ease-standard);
  }
  .theia-think__head:hover {
    color: var(--text-primary);
  }
  .theia-think__head:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-think__chevron {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 14px;
    height: 14px;
    line-height: 0;
    transition: transform var(--duration-fast) var(--ease-standard);
  }
  .theia-think__head[aria-expanded='true'] .theia-think__chevron {
    transform: rotate(90deg);
  }
  .theia-think__title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .theia-think__list {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 8px;
    list-style: none;
    margin: 4px 0 0;
    padding: 2px 0;
  }
  .theia-think__list::before {
    content: '';
    position: absolute;
    left: calc(var(--theia-think-node) / 2);
    top: 14px;
    bottom: 14px;
    width: 1px;
    background: var(--border);
    transform: translateX(-50%);
    pointer-events: none;
  }
  .theia-think__item {
    display: grid;
    grid-template-columns: var(--theia-think-node) minmax(0, 1fr);
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .theia-think__node {
    position: relative;
    z-index: 1;
    display: grid;
    place-items: center;
    width: var(--theia-think-node);
    height: var(--theia-think-node);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-secondary);
    line-height: 0;
  }
  .theia-think__dot {
    width: 6px;
    height: 6px;
    border-radius: var(--radius-pill);
    background: currentColor;
  }
  .theia-think__check {
    color: currentColor;
  }
  .theia-think__label {
    min-width: 0;
    color: var(--text-secondary);
    font-size: 0.85rem;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }
  .theia-think__item[data-kind='done'] .theia-think__node {
    color: var(--accent);
  }
  .theia-think__item[data-status='error'] .theia-think__node {
    color: var(--danger);
  }
  .theia-think__item[data-status='error'] .theia-think__label {
    color: var(--danger);
  }
  .theia-think__item[data-status='pending'] .theia-think__node {
    animation: theia-think-pulse 1.6s ease-in-out infinite;
  }
  @keyframes theia-think-pulse {
    0%,
    100% {
      opacity: 0.55;
    }
    50% {
      opacity: 1;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .theia-think__head,
    .theia-think__chevron {
      transition: none;
    }
    .theia-think__item[data-status='pending'] .theia-think__node {
      animation: none;
    }
  }
</style>
