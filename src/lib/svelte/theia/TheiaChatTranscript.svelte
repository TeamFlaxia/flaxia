<script lang="ts">
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import type { TheiaTranscriptEntry } from '../../theia/chat-transcript.ts';
import type { TheiaApprovalDecision } from '../../theia/types.ts';

let {
  entries,
  liveText,
  running,
}: {
  entries: TheiaTranscriptEntry[];
  liveText: string;
  running: boolean;
} = $props();

const DECISION_KEYS: Record<TheiaApprovalDecision, string> = {
  'allow-once': 'theia.activity_decision_allow_once',
  'allow-conversation': 'theia.activity_decision_allow_conversation',
  'allow-always': 'theia.activity_decision_allow_always',
  deny: 'theia.activity_decision_deny',
};
</script>

<div class="theia-transcript" role="log" aria-live="polite">
  {#if entries.length === 0 && !liveText && !running}
    <p class="theia-chat-empty">{$translate('theia.agent_idle')}</p>
  {/if}
  {#each entries as entry (entry.key)}
    {#if entry.role === 'user'}
      <div class="theia-row theia-row--user">
        <div class="theia-user-bubble">
          <span class="theia-role">{$translate(entry.labelKey)}</span>
          <p class="theia-user-text">{entry.text}</p>
        </div>
      </div>
    {:else if entry.role === 'assistant'}
      <div class="theia-row theia-row--assistant">
        <span class="theia-role">{$translate(entry.labelKey)}</span>
        <p class="theia-assistant-text">{entry.text}</p>
      </div>
    {:else if entry.role === 'tool'}
      <div class="theia-tool-card" class:is-error={entry.isError}>
        <div class="theia-card-head">
          <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('wrench', { width: '14', height: '14' })}</span>
          <span class="theia-tool-name">{entry.text}</span>
          <span
            class="theia-pill"
            data-tone={entry.status === 'error' ? 'danger' : entry.status === 'pending' ? 'accent' : 'success'}
          >
            {entry.status === 'error'
              ? $translate('theia.tool_error')
              : entry.status === 'pending'
                ? $translate('theia.running')
                : $translate('theia.tool_ok')}
          </span>
        </div>
        {#if entry.argsDetail}
          <pre class="theia-tool-detail theia-tool-args">{entry.argsDetail}</pre>
        {/if}
        {#if entry.detail}
          <pre class="theia-tool-detail">{entry.detail}</pre>
        {/if}
      </div>
    {:else}
      <div class="theia-approval-inline" class:is-error={entry.decision === 'deny'}>
        <div class="theia-card-head">
          <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('shield', { width: '14', height: '14' })}</span>
          <span class="theia-tool-name">{$translate(entry.labelKey)}</span>
          {#if entry.decision}
            <span class="theia-pill" data-tone={entry.decision === 'deny' ? 'danger' : 'success'}>
              {$translate(DECISION_KEYS[entry.decision])}
            </span>
          {/if}
        </div>
        <p class="theia-approval-summary">{entry.text}</p>
        {#if entry.detail}
          <pre class="theia-tool-detail">{entry.detail}</pre>
        {/if}
        {#if entry.cached}
          <span class="theia-cached">{$translate('theia.activity_cached')}</span>
        {/if}
      </div>
    {/if}
  {/each}
  {#if liveText}
    <div class="theia-row theia-row--assistant">
      <span class="theia-role">{$translate('theia.assistant')}</span>
      <p class="theia-assistant-text">{liveText}</p>
    </div>
  {/if}
  {#if running && !liveText}
    <div class="theia-typing" role="status">{$translate('theia.thinking')}</div>
  {/if}
</div>

<style>
  .theia-transcript {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 220px;
    max-height: min(58vh, 620px);
    overflow: auto;
    padding: 4px 2px 6px;
  }
  .theia-chat-empty {
    margin: 0;
    border: 1px dashed var(--border);
    border-radius: var(--radius-xl);
    background: var(--bg-secondary);
    padding: 24px 16px;
    color: var(--text-muted);
    text-align: center;
    font-size: 0.92rem;
  }
  .theia-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .theia-row--user {
    align-items: flex-end;
  }
  .theia-row--assistant {
    align-items: flex-start;
  }
  .theia-role {
    color: var(--text-muted);
    font-size: 0.68rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .theia-user-bubble {
    max-width: min(85%, 560px);
    border: 1px solid var(--accent-soft);
    border-radius: 20px 20px 6px 20px;
    background: var(--accent-soft);
    padding: 10px 14px;
  }
  .theia-user-text {
    margin: 2px 0 0;
    color: var(--text-primary);
    font-size: 0.95rem;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-assistant-text {
    margin: 0;
    color: var(--text-primary);
    font-size: 1rem;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-tool-card,
  .theia-approval-inline {
    display: flex;
    flex-direction: column;
    gap: 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius-xl);
    background: var(--bg-secondary);
    padding: 10px 12px;
  }
  .theia-approval-inline {
    border-color: var(--warning);
  }
  .theia-tool-card.is-error,
  .theia-approval-inline.is-error {
    border-color: var(--danger);
    background: var(--danger-soft);
  }
  .theia-card-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .theia-card-glyph {
    display: inline-flex;
    color: var(--text-muted);
    line-height: 0;
  }
  .theia-tool-name {
    flex: 1;
    min-width: 0;
    color: var(--text-primary);
    font-size: 0.86rem;
    font-weight: 600;
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }
  .theia-pill {
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    padding: 2px 9px;
    font-size: 0.7rem;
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
  .theia-tool-detail {
    margin: 0;
    max-height: 140px;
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
  .theia-tool-args {
    max-height: 80px;
    color: var(--text-muted);
  }
  .theia-approval-summary {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.9rem;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .theia-cached {
    color: var(--text-muted);
    font-size: 0.72rem;
  }
  .theia-typing {
    color: var(--text-muted);
    font-size: 0.85rem;
  }
</style>
