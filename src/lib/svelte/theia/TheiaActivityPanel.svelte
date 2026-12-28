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
    color: var(--text-secondary);
    font-size: 0.92rem;
  }
  .theia-empty-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    border: 1px dashed var(--border);
    border-radius: var(--radius-xl);
    background: var(--bg-secondary);
    padding: 28px 18px;
    text-align: center;
  }
  .theia-empty-glyph {
    display: inline-flex;
    color: var(--accent-text);
    line-height: 0;
  }
  .theia-empty-card h2 {
    margin: 0;
    color: var(--text-primary);
    font-size: 1rem;
  }
  .theia-empty-card p {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.9rem;
  }
  .theia-pill-btn {
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 8px 16px;
    font: inherit;
    font-size: 0.88rem;
    font-weight: 600;
    cursor: pointer;
  }
  .theia-pill-btn:hover {
    background: var(--bg-hover);
  }
  .theia-pill-btn--primary {
    border-color: var(--primary);
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-pill-btn--primary:hover {
    background: var(--primary-hover);
  }
  .theia-activity-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .theia-summary-pill {
    display: inline-flex;
    align-items: center;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-secondary);
    color: var(--text-secondary);
    padding: 2px 10px;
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
    background: var(--bg-tertiary);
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
    box-shadow: inset 0 0 0 1px var(--warning);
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
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }
  .theia-timeline-dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    margin-top: 15px;
    border-radius: var(--radius-pill);
    background: var(--border-strong);
  }
  .theia-timeline-dot[data-tone='accent'],
  .theia-timeline-dot[data-tone='success'] {
    background: var(--accent);
  }
  .theia-timeline-dot[data-tone='warning'] {
    background: var(--warning);
  }
  .theia-timeline-dot[data-tone='danger'] {
    background: var(--danger);
  }
  .theia-timeline-card {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-elevated);
    padding: 9px 12px;
    box-shadow: var(--shadow-xs);
  }
  .theia-timeline-item[data-kind='user'] .theia-timeline-card {
    border-color: var(--accent-soft);
    background: var(--accent-soft);
  }
  .theia-timeline-item[data-kind='assistant'] .theia-timeline-card {
    background: var(--bg-secondary);
  }
  .theia-timeline-item.is-error .theia-timeline-card {
    border-color: var(--danger);
  }
  .theia-timeline-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .theia-timeline-label {
    color: var(--text-muted);
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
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
    margin: 0;
    max-height: 130px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
    padding: 7px 9px;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 0.74rem;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>
