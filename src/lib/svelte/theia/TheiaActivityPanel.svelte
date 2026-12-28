<script lang="ts">
// Theia Activity tab: compact timeline built from the live session event log
// (turns, tool calls/results, approval decisions and receipts).
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import { buildTheiaActivity } from '../../theia/activity.ts';
import type { TheiaSessionEvent } from '../../theia/events.ts';

let {
  events,
  onGoChat,
}: {
  events: TheiaSessionEvent[];
  onGoChat?: () => void;
} = $props();

const activity = $derived(buildTheiaActivity(events));
const entries = $derived(activity.entries);
const summary = $derived(activity.summary);
</script>

<section class="theia-activity" aria-label={$translate('theia.tab_activity')}>
  <p class="theia-view-subtitle">{$translate('theia.activity_subtitle')}</p>

  {#if entries.length === 0}
    <div class="theia-empty-card">
      <span class="theia-empty-glyph" aria-hidden="true">{@html iconMarkup('poll', { width: '22', height: '22' })}</span>
      <h2>{$translate('theia.activity_empty_title')}</h2>
      <p>{$translate('theia.activity_empty_detail')}</p>
      <button class="theia-pill-btn theia-pill-btn--primary" type="button" onclick={() => onGoChat?.()}>
        {$translate('theia.activity_go_chat')}
      </button>
    </div>
  {:else}
    <div class="theia-activity-pills">
      {#if summary.running}
        <span class="theia-pill" data-tone="accent">{$translate('theia.activity_running')}</span>
      {/if}
      <span class="theia-summary-pill">{$translate('theia.activity_events')} {summary.events}</span>
      <span class="theia-summary-pill">{$translate('theia.activity_turns')} {summary.turns}</span>
      <span class="theia-summary-pill">{$translate('theia.activity_tool_events')} {summary.tools}</span>
      {#if summary.errors > 0}
        <span class="theia-pill" data-tone="danger">{$translate('theia.activity_errors')} {summary.errors}</span>
      {/if}
      {#if summary.approvals > 0}
        <span class="theia-pill" data-tone="warning">{$translate('theia.activity_approvals')} {summary.approvals}</span>
      {/if}
    </div>

    <ol class="theia-timeline">
      {#each entries as entry (entry.key)}
        <li class="theia-timeline-item" data-kind={entry.kind} class:is-error={entry.isError}>
          <span class="theia-timeline-dot" data-tone={entry.tone} aria-hidden="true"></span>
          <div class="theia-timeline-card">
            <div class="theia-timeline-head">
              <span class="theia-timeline-label">{$translate(entry.labelKey)}</span>
              {#if entry.statusKey}
                <span class="theia-pill" data-tone={entry.tone}>{$translate(entry.statusKey)}</span>
              {/if}
              {#if entry.cached}
                <span class="theia-cached">{$translate('theia.activity_cached')}</span>
              {/if}
            </div>
            <p class="theia-timeline-title">{entry.title}</p>
            {#if entry.detail}
              <pre class="theia-timeline-detail">{entry.detail}</pre>
            {/if}
          </div>
        </li>
      {/each}
    </ol>
  {/if}
</section>

<style>
  .theia-activity {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .theia-view-subtitle {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.84rem;
    text-align: center;
  }
  .theia-empty-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    border-radius: 24px;
    background: var(--bg-tertiary);
    padding: 32px 18px;
    text-align: center;
  }
  .theia-empty-glyph {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 16px;
    background: var(--bg-elevated);
    color: var(--text-secondary);
    line-height: 0;
  }
  .theia-empty-card h2 {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.95rem;
    font-weight: 600;
  }
  .theia-empty-card p {
    margin: 0;
    max-width: 300px;
    color: var(--text-muted);
    font-size: 0.86rem;
    line-height: 1.45;
  }
  .theia-pill-btn {
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-primary);
    padding: 8px 16px;
    font: inherit;
    font-size: 0.86rem;
    font-weight: 600;
    cursor: pointer;
  }
  .theia-pill-btn:hover {
    background: var(--bg-hover);
  }
  .theia-pill-btn--primary {
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-pill-btn--primary:hover {
    background: var(--primary-hover);
  }
  .theia-activity-pills {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
  }
  .theia-summary-pill {
    display: inline-flex;
    align-items: center;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    padding: 3px 10px;
    font-size: 0.74rem;
    font-variant-numeric: tabular-nums;
  }
  .theia-pill {
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    padding: 2px 9px;
    font-size: 0.72rem;
    font-weight: 600;
    white-space: nowrap;
    background: var(--bg-elevated);
    color: var(--text-secondary);
  }
  .theia-pill[data-tone='accent'],
  .theia-pill[data-tone='success'] {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-pill[data-tone='danger'] {
    background: var(--danger-soft);
    color: var(--danger-text);
  }
  .theia-pill[data-tone='warning'] {
    background: var(--bg-elevated);
    color: var(--text-secondary);
  }
  .theia-timeline {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .theia-timeline-item {
    display: block;
  }
  .theia-timeline-dot {
    display: none;
  }
  .theia-timeline-card {
    display: flex;
    flex-direction: column;
    gap: 4px;
    border-radius: 22px;
    background: var(--bg-tertiary);
    padding: 12px 14px;
  }
  .theia-timeline-item[data-kind='user'] .theia-timeline-card {
    background: var(--bg-input);
  }
  .theia-timeline-item[data-kind='assistant'] .theia-timeline-card {
    background: var(--bg-tertiary);
  }
  .theia-timeline-item.is-error .theia-timeline-card {
    background: var(--danger-soft);
  }
  .theia-timeline-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .theia-timeline-label {
    color: var(--text-muted);
    font-size: 0.74rem;
    font-weight: 600;
  }
  .theia-cached {
    color: var(--text-muted);
    font-size: 0.7rem;
  }
  .theia-timeline-title {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.86rem;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .theia-timeline-detail {
    margin: 4px 0 0;
    max-height: 130px;
    overflow: auto;
    border-radius: 14px;
    background: var(--bg-elevated);
    padding: 7px 9px;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 0.74rem;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>
