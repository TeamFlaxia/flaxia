<script lang="ts">
// Theia background updates card: a dismissible notice at the top of the chat
// area for approvals waiting on a decision and for finished/errored turns.
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';

let {
  approvalWaiting = false,
  turnOutcome = null,
  onView,
  onDismiss,
}: {
  approvalWaiting?: boolean;
  turnOutcome?: 'completed' | 'error' | null;
  onView?: () => void;
  onDismiss: () => void;
} = $props();

const count = $derived((approvalWaiting ? 1 : 0) + (turnOutcome ? 1 : 0));
const tone = $derived(turnOutcome === 'error' ? 'danger' : approvalWaiting ? 'accent' : 'success');
const summaryText = $derived.by(() => {
  const parts: string[] = [];
  if (approvalWaiting) parts.push($translate('theia.background_approval_waiting'));
  if (turnOutcome === 'completed') parts.push($translate('theia.background_turn_finished'));
  else if (turnOutcome === 'error') parts.push($translate('theia.background_turn_error'));
  return parts.join(' · ');
});
</script>

<div class="theia-updates" role="status" data-tone={tone}>
  <span class="theia-updates-glyph" aria-hidden="true">{@html iconMarkup('bell', { width: '16', height: '16' })}</span>
  <div class="theia-updates-body">
    <div class="theia-updates-head">
      <span class="theia-updates-title">{$translate('theia.background_updates_title')}</span>
      {#if count > 1}
        <span class="theia-updates-count">{$translate('theia.background_updates_count', { count })}</span>
      {/if}
    </div>
    <p class="theia-updates-summary">{summaryText}</p>
  </div>
  {#if onView}
    <button class="theia-updates-view" type="button" onclick={onView}>
      {$translate('theia.background_view')}
    </button>
  {/if}
  <button
    class="theia-updates-dismiss"
    type="button"
    onclick={onDismiss}
    aria-label={$translate('theia.background_dismiss')}
    title={$translate('theia.background_dismiss')}
  >
    <span aria-hidden="true">{@html iconMarkup('close', { width: '14', height: '14' })}</span>
  </button>
</div>

<style>
  .theia-updates {
    display: flex;
    align-items: center;
    gap: 10px;
    border: 1px solid var(--border);
    border-radius: 18px;
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 8px 10px;
    box-shadow: var(--shadow-xs);
  }
  .theia-updates-glyph {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 11px;
    background: var(--accent-soft);
    color: var(--accent-text);
    line-height: 0;
  }
  .theia-updates[data-tone='danger'] .theia-updates-glyph {
    background: var(--danger-soft);
    color: var(--danger-text);
  }
  .theia-updates-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .theia-updates-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .theia-updates-title {
    color: var(--text-primary);
    font-size: 0.82rem;
    font-weight: 600;
  }
  .theia-updates-count {
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    padding: 1px 7px;
    font-size: 0.68rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .theia-updates-summary {
    margin: 0;
    color: var(--text-secondary);
    font-size: 0.78rem;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .theia-updates-view {
    flex-shrink: 0;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--accent-soft);
    color: var(--accent-text);
    padding: 5px 12px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
  }
  .theia-updates-view:hover {
    background: var(--bg-hover);
  }
  .theia-updates-dismiss {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }
  .theia-updates-dismiss:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-updates-view:focus-visible,
  .theia-updates-dismiss:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
