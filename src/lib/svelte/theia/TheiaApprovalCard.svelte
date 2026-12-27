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
    <h3 id="theia-agent-approval-title">{$translate('theia.approve_title')}</h3>
  </div>
  <p class="theia-approval-summary">{request.summary}</p>
  <p class="theia-approval-kind">{$translate('theia.approval')}: {request.actionKind}</p>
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
    gap: 8px;
    border: 1px solid var(--warning);
    border-radius: var(--radius-xl);
    background: var(--bg-secondary);
    padding: 12px 14px;
    box-shadow: var(--shadow-xs);
  }
  .theia-approval-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .theia-approval-glyph {
    display: inline-flex;
    color: var(--warning);
    line-height: 0;
  }
  .theia-approval-head h3 {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.95rem;
  }
  .theia-approval-summary {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.9rem;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .theia-approval-kind {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.78rem;
  }
  .theia-approval-args {
    margin: 0;
    max-height: 180px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-primary);
    padding: 8px 10px;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 0.76rem;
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
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 6px 14px;
    font: inherit;
    font-size: 0.84rem;
    cursor: pointer;
  }
  .theia-btn:hover {
    background: var(--bg-hover);
  }
  .theia-btn--primary {
    border-color: var(--primary);
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-btn--primary:hover {
    background: var(--primary-hover);
  }
  .theia-btn--danger {
    border-color: var(--danger);
    color: var(--danger-text);
  }
  .theia-btn--danger:hover {
    background: var(--danger-soft);
  }
</style>
