<script lang="ts">
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import type { TheiaApprovalDecision, TheiaApprovalRequest } from '../../theia/types.ts';

let {
  request,
  alwaysAsk,
  onDecide,
}: {
  request: TheiaApprovalRequest;
  alwaysAsk: boolean;
  onDecide: (decision: TheiaApprovalDecision) => void;
} = $props();
</script>

<div class="theia-approval-card" role="alertdialog" aria-labelledby="theia-agent-approval-title">
  <div class="theia-approval-head">
    <span class="theia-approval-glyph" aria-hidden="true">{@html iconMarkup('shield', { width: '16', height: '16' })}</span>
    <div class="theia-approval-meta">
      <h3 id="theia-agent-approval-title">{$translate('theia.approve_title')}</h3>
      <span class="theia-approval-kind">{$translate('theia.approval')}: {request.actionKind}</span>
    </div>
  </div>
  <p class="theia-approval-summary">{request.summary}</p>
  <pre class="theia-approval-args">{request.argsPreview}</pre>
  <div class="theia-approval-actions">
    <button class="theia-btn theia-btn--primary" type="button" onclick={() => onDecide('allow-once')}>
      {$translate('theia.approve_once')}
    </button>
    {#if !alwaysAsk}
      <button class="theia-btn" type="button" onclick={() => onDecide('allow-conversation')}>
        {$translate('theia.allow_conversation')}
      </button>
      <button class="theia-btn" type="button" onclick={() => onDecide('allow-always')}>
        {$translate('theia.allow_always')}
      </button>
    {/if}
    <button class="theia-btn theia-btn--danger" type="button" onclick={() => onDecide('deny')}>
      {$translate('theia.deny')}
    </button>
  </div>
</div>

<style>
  .theia-approval-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    width: min(94%, 540px);
    box-sizing: border-box;
    align-self: flex-start;
    border-radius: 24px;
    background: var(--bg-tertiary);
    padding: 14px 16px;
  }
  .theia-approval-head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .theia-approval-glyph {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 12px;
    background: var(--bg-elevated);
    color: var(--warning);
    line-height: 0;
  }
  .theia-approval-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .theia-approval-head h3 {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.92rem;
    font-weight: 600;
  }
  .theia-approval-kind {
    color: var(--text-muted);
    font-size: 0.76rem;
  }
  .theia-approval-summary {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.9rem;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .theia-approval-args {
    margin: 0;
    max-height: 160px;
    overflow: auto;
    border-radius: 14px;
    background: var(--bg-elevated);
    padding: 8px 10px;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 0.74rem;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-approval-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .theia-btn {
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 7px 14px;
    font: inherit;
    font-size: 0.82rem;
    font-weight: 600;
    box-shadow: var(--shadow-xs);
    cursor: pointer;
  }
  .theia-btn:hover {
    background: var(--bg-hover);
  }
  .theia-btn--primary {
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-btn--primary:hover {
    background: var(--primary-hover);
  }
  .theia-btn--danger {
    background: var(--danger-soft);
    color: var(--danger-text);
    box-shadow: none;
  }
  .theia-btn--danger:hover {
    background: var(--danger-soft);
  }
</style>
