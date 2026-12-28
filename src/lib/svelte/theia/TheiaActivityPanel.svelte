<script lang="ts">
// Theia Activity tab: compact timeline built from the live session event log
// (turns, tool calls/results, approval decisions and receipts).
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import {
  buildTheiaActivity,
  buildTheiaAuditTimeline,
  filterTheiaActivityEntries,
  type TheiaActivityFilter,
} from '../../theia/activity.ts';
import type { TheiaSessionEvent } from '../../theia/events.ts';

let {
  events,
  onGoChat,
}: {
  events: TheiaSessionEvent[];
  onGoChat?: () => void;
} = $props();

let filter = $state<TheiaActivityFilter>('all');

const activity = $derived(buildTheiaActivity(events));
const entries = $derived(activity.entries);
const summary = $derived(activity.summary);
const filteredEntries = $derived(filterTheiaActivityEntries(entries, filter));
const auditTimeline = $derived(buildTheiaAuditTimeline(events));
const needsReviewCount = $derived(summary.needsReview);

function formatAuditTime(at: number): string {
  if (!Number.isFinite(at)) return '';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function isoTime(at: number): string | undefined {
  if (!Number.isFinite(at)) return undefined;
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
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
    <div class="theia-filter-bar" role="group" aria-label={$translate('theia.activity_filters')}>
      <button
        type="button"
        class="theia-filter-pill"
        class:is-active={filter === 'all'}
        aria-pressed={filter === 'all'}
        onclick={() => (filter = 'all')}
      >
        {$translate('theia.activity_filter_all')}
        <span class="theia-filter-count">{entries.length}</span>
      </button>
      <button
        type="button"
        class="theia-filter-pill"
        class:is-active={filter === 'needs-review'}
        aria-pressed={filter === 'needs-review'}
        onclick={() => (filter = 'needs-review')}
      >
        {$translate('theia.activity_filter_needs_review')}
        <span class="theia-filter-count">{needsReviewCount}</span>
      </button>
    </div>

    {#if filter === 'needs-review' && filteredEntries.length === 0}
      <div class="theia-empty-card">
        <span class="theia-empty-glyph" data-tone="success" aria-hidden="true">
          {@html iconMarkup('check', { width: '22', height: '22' })}
        </span>
        <h2>{$translate('theia.activity_needs_review_empty_title')}</h2>
        <p>{$translate('theia.activity_needs_review_empty_detail')}</p>
        <button class="theia-pill-btn" type="button" onclick={() => (filter = 'all')}>
          {$translate('theia.activity_filter_all')}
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
        {#each filteredEntries as entry (entry.key)}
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

    <section class="theia-audit" aria-label={$translate('theia.activity_audit_title')}>
      <h2 class="theia-audit-title">{$translate('theia.activity_audit_title')}</h2>
      {#if auditTimeline.length === 0}
        <p class="theia-audit-empty">{$translate('theia.activity_audit_empty')}</p>
      {:else}
        <ol class="theia-audit-list">
          {#each auditTimeline as item (item.key)}
            <li class="theia-audit-item" data-kind={item.kind} class:is-error={item.isError}>
              <span class="theia-audit-dot" data-tone={item.tone} aria-hidden="true"></span>
              <div class="theia-audit-body">
                <div class="theia-audit-head">
                  <span class="theia-audit-label">{$translate(item.labelKey)}</span>
                  {#if item.statusKey}
                    <span class="theia-pill" data-tone={item.tone}>{$translate(item.statusKey)}</span>
                  {/if}
                  {#if item.cached}
                    <span class="theia-cached">{$translate('theia.activity_cached')}</span>
                  {/if}
                  <time class="theia-audit-time" datetime={isoTime(item.at)}>{formatAuditTime(item.at)}</time>
                </div>
                <p class="theia-audit-tool">{item.tool}</p>
                {#if item.operationId}
                  <p class="theia-audit-op">{item.operationId}</p>
                {/if}
              </div>
            </li>
          {/each}
        </ol>
      {/if}
    </section>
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
  .theia-empty-glyph[data-tone='success'] {
    background: var(--accent-soft);
    color: var(--accent-text);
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
  .theia-filter-bar {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
    align-self: center;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    padding: 4px;
  }
  .theia-filter-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--text-secondary);
    padding: 6px 12px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
  }
  .theia-filter-pill:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-filter-pill.is-active {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-filter-pill:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-filter-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-secondary);
    padding: 0 5px;
    font-size: 0.7rem;
    font-variant-numeric: tabular-nums;
  }
  .theia-audit {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 4px;
  }
  .theia-audit-title {
    margin: 0;
    color: var(--text-secondary);
    font-size: 0.8rem;
    font-weight: 600;
    text-align: center;
  }
  .theia-audit-empty {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.8rem;
    text-align: center;
  }
  .theia-audit-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .theia-audit-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    border-radius: 18px;
    background: var(--bg-tertiary);
    padding: 9px 12px;
  }
  .theia-audit-item.is-error {
    background: var(--danger-soft);
  }
  .theia-audit-dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    margin-top: 4px;
    border-radius: var(--radius-pill);
    background: var(--text-muted);
  }
  .theia-audit-dot[data-tone='accent'],
  .theia-audit-dot[data-tone='success'] {
    background: var(--accent);
  }
  .theia-audit-dot[data-tone='danger'] {
    background: var(--danger);
  }
  .theia-audit-dot[data-tone='warning'] {
    background: var(--warning);
  }
  .theia-audit-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .theia-audit-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .theia-audit-label {
    color: var(--text-muted);
    font-size: 0.72rem;
    font-weight: 600;
  }
  .theia-audit-time {
    margin-left: auto;
    color: var(--text-muted);
    font-size: 0.7rem;
    font-variant-numeric: tabular-nums;
  }
  .theia-audit-tool {
    margin: 0;
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: 0.78rem;
    overflow-wrap: anywhere;
  }
  .theia-audit-op {
    margin: 0;
    color: var(--text-muted);
    font-family: var(--font-mono);
    font-size: 0.7rem;
    overflow-wrap: anywhere;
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
