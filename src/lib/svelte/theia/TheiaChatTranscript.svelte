<script lang="ts">
// Theia chat transcript: calm Muse-like bubbles for user/assistant messages
// with soft attached cards for tool runs and approvals. No role labels or
// heavy borders; tool/approval details stay available in a collapsible row.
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
          <p class="theia-user-text">{entry.text}</p>
        </div>
      </div>
    {:else if entry.role === 'assistant'}
      <div class="theia-row theia-row--assistant">
        <div class="theia-assistant-bubble">
          <p class="theia-assistant-text">{entry.text}</p>
        </div>
      </div>
    {:else if entry.role === 'tool'}
      <div class="theia-tool-card" class:is-error={entry.isError}>
        <div class="theia-card-head">
          <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('wrench', { width: '16', height: '16' })}</span>
          <div class="theia-card-meta">
            <span class="theia-tool-name">{entry.text}</span>
            {#if entry.argsDetail}
              <span class="theia-card-sub">{entry.argsDetail}</span>
            {/if}
          </div>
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
        {#if entry.argsDetail || entry.detail}
          <details class="theia-card-details">
            <summary>{$translate('theia.details')}</summary>
            {#if entry.argsDetail}
              <pre class="theia-tool-detail theia-tool-args">{entry.argsDetail}</pre>
            {/if}
            {#if entry.detail}
              <pre class="theia-tool-detail">{entry.detail}</pre>
            {/if}
          </details>
        {/if}
      </div>
    {:else}
      <div class="theia-approval-inline" class:is-error={entry.decision === 'deny'}>
        <div class="theia-card-head">
          <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('shield', { width: '16', height: '16' })}</span>
          <div class="theia-card-meta">
            <span class="theia-tool-name">{$translate(entry.labelKey)}</span>
          </div>
          {#if entry.decision}
            <span class="theia-pill" data-tone={entry.decision === 'deny' ? 'danger' : 'success'}>
              {$translate(DECISION_KEYS[entry.decision])}
            </span>
          {/if}
        </div>
        <p class="theia-approval-summary">{entry.text}</p>
        {#if entry.detail || entry.cached}
          <details class="theia-card-details">
            <summary>{$translate('theia.details')}</summary>
            {#if entry.detail}
              <pre class="theia-tool-detail">{entry.detail}</pre>
            {/if}
            {#if entry.cached}
              <span class="theia-cached">{$translate('theia.activity_cached')}</span>
            {/if}
          </details>
        {/if}
      </div>
    {/if}
  {/each}
  {#if liveText}
    <div class="theia-row theia-row--assistant">
      <div class="theia-assistant-bubble">
        <p class="theia-assistant-text">{liveText}</p>
      </div>
    </div>
  {/if}
  {#if running && !liveText}
    <div class="theia-typing" role="status">{$translate('theia.thinking')}</div>
  {/if}
</div>

<style>
  .theia-transcript {
    flex: 1;
    min-height: 200px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow: auto;
    padding: 4px 2px 8px;
    scrollbar-width: thin;
  }
  .theia-chat-empty {
    margin: auto;
    max-width: 300px;
    color: var(--text-muted);
    font-size: 0.92rem;
    line-height: 1.5;
    text-align: center;
    padding: 24px 8px;
  }
  .theia-row {
    display: flex;
    flex-direction: column;
  }
  .theia-row--user {
    align-items: flex-end;
  }
  .theia-row--assistant {
    align-items: flex-start;
  }
  .theia-user-bubble {
    max-width: min(78%, 420px);
    border-radius: 22px 22px 8px 22px;
    background: var(--bg-input);
    padding: 10px 15px;
  }
  .theia-assistant-bubble {
    max-width: min(90%, 540px);
    border-radius: 22px 22px 22px 8px;
    background: var(--bg-tertiary);
    padding: 12px 16px;
  }
  .theia-user-text,
  .theia-assistant-text {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.95rem;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-tool-card,
  .theia-approval-inline {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: min(94%, 540px);
    box-sizing: border-box;
    border-radius: 24px;
    background: var(--bg-tertiary);
    padding: 12px 14px;
  }
  .theia-tool-card.is-error,
  .theia-approval-inline.is-error {
    background: var(--danger-soft);
  }
  .theia-card-head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .theia-card-glyph {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 12px;
    background: var(--bg-elevated);
    color: var(--text-secondary);
    line-height: 0;
  }
  .theia-card-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .theia-tool-name {
    color: var(--text-primary);
    font-size: 0.9rem;
    font-weight: 600;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }
  .theia-card-sub {
    color: var(--text-muted);
    font-size: 0.78rem;
    line-height: 1.35;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .theia-pill {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    padding: 2px 9px;
    font-size: 0.7rem;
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
  .theia-card-details {
    min-width: 0;
  }
  .theia-approval-summary {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.88rem;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .theia-card-details summary {
    cursor: pointer;
    color: var(--text-secondary);
    font-size: 0.78rem;
    font-weight: 600;
  }
  .theia-tool-detail {
    margin: 6px 0 0;
    max-height: 140px;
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
  .theia-tool-args {
    max-height: 80px;
    color: var(--text-muted);
  }
  .theia-cached {
    display: block;
    margin-top: 6px;
    color: var(--text-muted);
    font-size: 0.72rem;
  }
  .theia-typing {
    align-self: flex-start;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    padding: 10px 16px;
    font-size: 0.88rem;
  }
</style>
