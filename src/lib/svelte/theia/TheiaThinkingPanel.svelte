<script lang="ts">
// A single collapsible thinking-timeline card: muted header with a rotating
// chevron, concise tool/step/done rows connected by a subtle vertical line.
// Rows expand on click to reveal shell output, code, search results, images or
// nested subagent children without leaving the chat transcript.
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import { buildTheiaThinkDetail } from '../../theia/thinking-detail.ts';
import type { TheiaThinkItem } from '../../theia/thinking-timeline.ts';
import TheiaThinkingDetail from './TheiaThinkingDetail.svelte';

let {
  items,
  running = false,
  durationMs = null,
  defaultOpen = false,
  title,
  thoughts,
  tools,
  liveThinking,
}: {
  items: TheiaThinkItem[];
  running?: boolean;
  durationMs?: number | null;
  defaultOpen?: boolean;
  title?: string;
  thoughts?: number;
  tools?: number;
  liveThinking?: string;
} = $props();

let open = $state(defaultOpen);
let elapsedSeconds = $state(0);
let expandedKeys = $state<Record<string, boolean>>({});

$effect(() => {
  if (!running) {
    elapsedSeconds = 0;
    return;
  }
  const started = Date.now();
  elapsedSeconds = 0;
  const tick = () => {
    elapsedSeconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
  };
  tick();
  const id = setInterval(tick, 1000);
  return () => clearInterval(id);
});

function formatSeconds(ms: number): string {
  return String(Math.max(1, Math.round(ms / 1000)));
}

function toggleRow(key: string): void {
  expandedKeys = { ...expandedKeys, [key]: expandedKeys[key] !== true };
}

const runningTitle = $derived.by(() => {
  if (title) return title;
  if (typeof thoughts === 'number' || typeof tools === 'number') {
    return $translate('theia.building_answer', {
      thoughts: String(thoughts ?? 0),
      tools: String(tools ?? 0),
    });
  }
  return $translate('theia.thinking_now');
});

const heading = $derived.by(() => {
  if (title) return title;
  if (typeof durationMs === 'number' && durationMs > 0) {
    return $translate('theia.thinking_worked', { seconds: formatSeconds(durationMs) });
  }
  return $translate('theia.thinking_tools');
});
</script>

{#snippet nodeMarkup(kind: TheiaThinkItem['kind'])}
  {#if kind === 'tool'}
    {@html iconMarkup('wrench', { width: '14', height: '14' })}
  {:else if kind === 'approval'}
    {@html iconMarkup('shield', { width: '14', height: '14' })}
  {:else if kind === 'done'}
    <svg class="theia-think__check" viewBox="0 0 16 16" width="16" height="16">
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.3" />
      <path
        pathLength="1"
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
{/snippet}

{#snippet rowChevron()}
  <span class="theia-think__row-chevron" aria-hidden="true">
    <svg viewBox="0 0 16 16" width="12" height="12">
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
{/snippet}

{#snippet renderRow(item: TheiaThinkItem, depth: number, index: number)}
  {@const label = $translate(item.labelKey, item.params)}
  {@const pending = item.status === 'pending'}
  {@const detail = buildTheiaThinkDetail(item, { liveThinking })}
  {@const children = item.children ?? []}
  {@const expandable = detail !== null || children.length > 0}
  {@const expanded = expandedKeys[item.key] === true}
  <li
    class="theia-think__item"
    class:theia-think__item--nested={depth > 0}
    data-kind={item.kind}
    data-category={item.category}
    data-status={item.status ?? 'ok'}
    data-active={pending ? 'true' : undefined}
    data-expandable={expandable ? 'true' : undefined}
    style={`--theia-think-index: ${Math.min(index, 6)}`}
  >
    {#if expandable}
      <button
        type="button"
        class="theia-think__row"
        aria-expanded={expanded}
        tabindex={open ? undefined : -1}
        onclick={() => toggleRow(item.key)}
      >
        <span class="theia-think__node" aria-hidden="true">
          {@render nodeMarkup(item.kind)}
        </span>
        <span
          class="theia-think__label"
          class:theia-think__shimmer={pending}
          data-text={pending ? label : undefined}>{label}</span
        >
        {@render rowChevron()}
      </button>
    {:else}
      <div class="theia-think__row theia-think__row--static">
        <span class="theia-think__node" aria-hidden="true">
          {@render nodeMarkup(item.kind)}
        </span>
        <span
          class="theia-think__label"
          class:theia-think__shimmer={pending}
          data-text={pending ? label : undefined}>{label}</span
        >
      </div>
    {/if}
    {#if expandable && expanded}
      <div class="theia-think__expand">
        {#if detail}
          <TheiaThinkingDetail {detail} />
        {/if}
        {#if children.length > 0}
          <ol class="theia-think__list theia-think__list--nested">
            {#each children as child, childIndex (child.key)}
              {@render renderRow(child, depth + 1, childIndex)}
            {/each}
          </ol>
        {/if}
      </div>
    {/if}
  </li>
{/snippet}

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
    <span class="theia-think__title">
      {#if running}
        <span class="theia-think__shimmer" data-text={runningTitle}>{runningTitle}</span>
        <span class="theia-think__time"
          >{$translate('theia.thinking_elapsed', { seconds: elapsedSeconds })}</span
        >
      {:else}
        {heading}
      {/if}
    </span>
  </button>
  <div class="theia-think__body" class:is-open={open} aria-hidden={!open} inert={!open}>
    <div class="theia-think__clip">
      {#if items.length > 0}
        <ol class="theia-think__list">
          {#each items as item, index (item.key)}
            {@render renderRow(item, 0, index)}
          {/each}
        </ol>
      {/if}
    </div>
  </div>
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
  .theia-think__body {
    display: grid;
    grid-template-rows: 0fr;
    transition: grid-template-rows var(--duration-fast) var(--ease-standard);
  }
  .theia-think__body.is-open {
    grid-template-rows: 1fr;
  }
  .theia-think__clip {
    min-height: 0;
    overflow: hidden;
  }
  .theia-think__list {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 8px;
    list-style: none;
    margin: 0;
    padding: 4px 0 2px;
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
  .theia-think__list--nested {
    gap: 6px;
    margin: 6px 0 0 calc(var(--theia-think-node) / 2);
    padding: 0 0 0 calc(var(--theia-think-node) / 2 + 8px);
    border-left: 1px solid var(--border);
  }
  .theia-think__list--nested::before {
    display: none;
  }
  .theia-think__item {
    display: flex;
    flex-direction: column;
    min-width: 0;
    animation: theia-think-item-in 280ms var(--ease-out) both;
    animation-delay: calc(var(--theia-think-index, 0) * 60ms);
  }
  @keyframes theia-think-item-in {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }
  .theia-think__row {
    display: grid;
    grid-template-columns: var(--theia-think-node) minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 8px;
    background: none;
    color: inherit;
    padding: 0;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: color var(--duration-fast) var(--ease-standard);
  }
  .theia-think__row--static {
    grid-template-columns: var(--theia-think-node) minmax(0, 1fr);
    cursor: default;
  }
  .theia-think__row:hover .theia-think__label {
    color: var(--text-primary);
  }
  .theia-think__row--static:hover .theia-think__label {
    color: var(--text-secondary);
  }
  .theia-think__row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-think__row-chevron {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    color: var(--text-muted);
    line-height: 0;
    transition: transform var(--duration-fast) var(--ease-standard);
  }
  .theia-think__row[aria-expanded='true'] .theia-think__row-chevron {
    transform: rotate(90deg);
  }
  .theia-think__expand {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    margin: 6px 0 4px calc(var(--theia-think-node) + 8px);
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
  .theia-think--running .theia-think__node {
    background: var(--bg-elevated);
  }
  .theia-think__dot {
    width: 6px;
    height: 6px;
    border-radius: var(--radius-pill);
    background: currentColor;
  }
  .theia-think__check {
    color: currentColor;
    transform-origin: center;
  }
  .theia-think__item[data-kind='done'] .theia-think__check {
    animation: theia-think-check-in 280ms var(--ease-out) both;
  }
  .theia-think__item[data-kind='done'] .theia-think__check path {
    stroke-dasharray: 1;
    stroke-dashoffset: 1;
    animation: theia-think-check-draw 360ms var(--ease-out) 120ms forwards;
  }
  @keyframes theia-think-check-in {
    from {
      opacity: 0;
      transform: scale(0.7);
    }
    to {
      opacity: 1;
      transform: scale(1);
    }
  }
  @keyframes theia-think-check-draw {
    to {
      stroke-dashoffset: 0;
    }
  }
  .theia-think__label {
    min-width: 0;
    color: var(--text-secondary);
    font-size: 0.85rem;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }
  .theia-think__shimmer {
    display: inline-block;
    background-image: linear-gradient(
      90deg,
      var(--text-muted) 0%,
      var(--text-primary) 50%,
      var(--text-muted) 100%
    );
    background-size: 200% 100%;
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    -webkit-text-fill-color: transparent;
    animation: theia-think-shimmer 1.8s linear infinite;
  }
  @keyframes theia-think-shimmer {
    from {
      background-position: 200% 0;
    }
    to {
      background-position: -200% 0;
    }
  }
  .theia-think__time {
    margin-left: 6px;
    color: var(--text-muted);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    font-size: inherit;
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
    .theia-think__chevron,
    .theia-think__row-chevron {
      transition: none;
    }
    .theia-think__body {
      transition: none;
    }
    .theia-think__item {
      animation: none;
    }
    .theia-think__item[data-status='pending'] .theia-think__node {
      animation: none;
    }
    .theia-think__item[data-kind='done'] .theia-think__check {
      animation: none;
    }
    .theia-think__item[data-kind='done'] .theia-think__check path {
      animation: none;
      stroke-dashoffset: 0;
    }
    .theia-think__shimmer {
      animation: none;
      background: none;
      color: var(--text-secondary);
      -webkit-text-fill-color: currentColor;
    }
  }
</style>
