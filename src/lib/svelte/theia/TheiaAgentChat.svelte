<script lang="ts">
// Theia agent chat: the in-browser, event-sourced agent loop wired to the
// Alpine guest `run_command` tool, approvals and the Wisp model forwarder.
import { onDestroy } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { TheiaAgent } from '../../theia/agent.ts';
import { ApprovalGate, isAlwaysAskKind } from '../../theia/approvals.ts';
import { createRunCommandTool } from '../../theia/dev-tools.ts';
import { SessionLog, type TheiaSessionEvent } from '../../theia/events.ts';
import { createTheiaGuestExec } from '../../theia/guest-exec.ts';
import { createTheiaTicketProvider, streamTheiaChatCompletion, TheiaModelError } from '../../theia/model-client.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';
import type { TheiaPhase } from '../../theia/runtime-types.ts';
import { TheiaToolError, TheiaToolRuntime } from '../../theia/tools.ts';
import type { TheiaApprovalDecision, TheiaApprovalRequest, TheiaProviderCredential } from '../../theia/types.ts';

let {
  runtime,
  phase,
  credential,
}: {
  runtime: TheiaRuntime | null;
  phase: TheiaPhase;
  credential: TheiaProviderCredential | null;
} = $props();

interface TranscriptEntry {
  key: string;
  role: 'user' | 'assistant' | 'tool' | 'approval';
  labelKey: string;
  text: string;
  detail?: string;
  isError?: boolean;
}

function safeJson(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    const json = JSON.stringify(value, null, 2);
    return typeof json === 'string' ? json : String(value);
  } catch {
    return String(value);
  }
}

function buildTranscript(events: readonly TheiaSessionEvent[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  for (const event of events) {
    switch (event.type) {
      case 'user/message':
        entries.push({ key: `${event.seq}`, role: 'user', labelKey: 'theia.you', text: event.text });
        break;
      case 'assistant/message':
        if (event.text) {
          entries.push({ key: `${event.seq}`, role: 'assistant', labelKey: 'theia.assistant', text: event.text });
        }
        break;
      case 'tool/call':
        entries.push({
          key: `${event.seq}`,
          role: 'tool',
          labelKey: 'theia.tool',
          text: event.tool,
          detail: safeJson(event.args),
        });
        break;
      case 'tool/result':
        entries.push({
          key: `${event.seq}`,
          role: 'tool',
          labelKey: 'theia.tool',
          text: event.tool,
          detail: safeJson(event.output),
          isError: Boolean(event.isError),
        });
        break;
      case 'approval/asked':
        entries.push({
          key: `${event.seq}`,
          role: 'approval',
          labelKey: 'theia.approval',
          text: `${event.actionKind}: ${event.summary}`,
          detail: event.argsPreview,
        });
        break;
      case 'approval/decided':
        entries.push({
          key: `${event.seq}`,
          role: 'approval',
          labelKey: 'theia.approval',
          text: `${event.decision}${event.cached ? ' (cached)' : ''}`,
        });
        break;
      default:
        break;
    }
  }
  return entries;
}

let input = $state('');
let running = $state(false);
let liveText = $state('');
let errorText = $state<string | null>(null);
let events = $state<TheiaSessionEvent[]>([]);
let pendingApproval = $state.raw<{
  request: TheiaApprovalRequest;
  resolve: (decision: TheiaApprovalDecision) => void;
} | null>(null);
let abortController: AbortController | null = null;

const approvalGate = new ApprovalGate(
  (request) =>
    new Promise<TheiaApprovalDecision>((resolve) => {
      pendingApproval = { request, resolve };
    }),
);
const sessionLog = new SessionLog();
const toolRuntime = new TheiaToolRuntime({
  approvals: approvalGate,
  events: sessionLog,
  sessionId: 'theia-agent',
  tools: [createRunCommandTool(createTheiaGuestExec(() => runtime?.kernel ?? null))],
});
const ticketProvider = createTheiaTicketProvider();
const agent = new TheiaAgent({
  tools: toolRuntime,
  sessionLog,
  sessionId: 'theia-agent',
  stream: (request) => streamTheiaChatCompletion({ ...request, ticketProvider }),
});

const transcript = $derived(buildTranscript(events));
const guestRunning = $derived(phase === 'running' && runtime !== null);
const alwaysAsk = $derived(pendingApproval ? isAlwaysAskKind(pendingApproval.request.actionKind) : false);
const hasModel = $derived(Boolean(credential?.defaultModel?.trim()));
const canSend = $derived(!running && credential !== null && hasModel && input.trim().length > 0);
const canStop = $derived(running);

function refreshEvents(): void {
  events = sessionLog.events;
}

function decideApproval(decision: TheiaApprovalDecision): void {
  const pending = pendingApproval;
  if (!pending) return;
  pendingApproval = null;
  pending.resolve(decision);
}

async function send(): Promise<void> {
  const activeCredential = credential;
  const text = input.trim();
  if (!activeCredential || !text || running) return;
  if (!activeCredential.defaultModel?.trim()) {
    errorText = $translate('theia.model_required_hint');
    return;
  }
  running = true;
  errorText = null;
  liveText = '';
  input = '';
  const controller = new AbortController();
  abortController = controller;
  try {
    await agent.runTurn({
      userText: text,
      credential: activeCredential,
      model: activeCredential.defaultModel,
      sessionId: 'theia-agent',
      signal: controller.signal,
      onTextDelta: (delta) => {
        liveText += delta;
      },
      onEvent: (event) => {
        refreshEvents();
        if (event.type === 'assistant/message') liveText = '';
      },
    });
  } catch (error) {
    if (error instanceof TheiaModelError) {
      errorText = `${error.code}: ${error.message}`;
    } else if (error instanceof TheiaToolError) {
      errorText = `${error.code}: ${error.message}`;
    } else {
      errorText = error instanceof Error ? error.message : String(error);
    }
  } finally {
    running = false;
    liveText = '';
    abortController = null;
    refreshEvents();
  }
}

function stop(): void {
  const pending = pendingApproval;
  if (pending) {
    pendingApproval = null;
    pending.resolve('deny');
  }
  abortController?.abort();
}

onDestroy(() => {
  abortController?.abort();
  const pending = pendingApproval;
  if (!pending) return;
  pendingApproval = null;
  pending.resolve('deny');
});
</script>

<div class="theia-agent">
  <h3>{$translate('theia.agent')}</h3>
  {#if !guestRunning}
    <p class="theia-hint">{$translate('theia.agent_guest_hint')}</p>
  {/if}
  {#if credential && !hasModel}
    <p class="theia-hint">{$translate('theia.model_required_hint')}</p>
  {/if}

  <div class="theia-transcript" role="log" aria-live="polite">
    {#if transcript.length === 0 && !liveText && !running}
      <p class="theia-hint">{$translate('theia.agent_idle')}</p>
    {/if}
    {#each transcript as entry (entry.key)}
      <div class="theia-message" data-role={entry.role} class:theia-message-error={entry.isError}>
        <span class="theia-message-role">{$translate(entry.labelKey)}</span>
        <div class="theia-message-body">
          <div class="theia-message-text">{entry.text}</div>
          {#if entry.detail}
            <pre class="theia-message-detail">{entry.detail}</pre>
          {/if}
        </div>
      </div>
    {/each}
    {#if liveText}
      <div class="theia-message" data-role="assistant">
        <span class="theia-message-role">{$translate('theia.assistant')}</span>
        <div class="theia-message-body">
          <div class="theia-message-text">{liveText}</div>
        </div>
      </div>
    {/if}
    {#if running && !liveText}
      <p class="theia-hint">{$translate('theia.thinking')}</p>
    {/if}
  </div>

  {#if pendingApproval}
    <div class="theia-approval" role="alertdialog" aria-labelledby="theia-agent-approval-title">
      <h3 id="theia-agent-approval-title">{$translate('theia.approve_title')}</h3>
      <p class="theia-approval-summary">{pendingApproval.request.summary}</p>
      <p class="theia-approval-kind">
        {$translate('theia.approval')}: {pendingApproval.request.actionKind}
      </p>
      <pre class="theia-approval-args">{pendingApproval.request.argsPreview}</pre>
      <div class="theia-approval-actions">
        <button class="theia-button theia-button-primary" type="button" onclick={() => decideApproval('allow-once')}>
          {$translate('theia.approve_once')}
        </button>
        {#if !alwaysAsk}
          <button class="theia-button" type="button" onclick={() => decideApproval('allow-conversation')}>
            {$translate('theia.allow_conversation')}
          </button>
          <button class="theia-button" type="button" onclick={() => decideApproval('allow-always')}>
            {$translate('theia.allow_always')}
          </button>
        {/if}
        <button class="theia-button theia-button-danger" type="button" onclick={() => decideApproval('deny')}>
          {$translate('theia.deny')}
        </button>
      </div>
    </div>
  {/if}

  {#if errorText}
    <p class="theia-error" role="alert">{$translate('theia.agent_error')}: {errorText}</p>
  {/if}

  <form
    class="theia-agent-form"
    onsubmit={(event) => {
      event.preventDefault();
      void send();
    }}
  >
    <label class="theia-sr-only" for="theia-agent-input">{$translate('theia.agent')}</label>
    <textarea
      id="theia-agent-input"
      class="theia-agent-input"
      bind:value={input}
      placeholder={$translate('theia.agent_placeholder')}
      rows="2"
      disabled={running}
    ></textarea>
    <div class="theia-agent-actions">
      <button class="theia-button theia-button-primary" type="submit" disabled={!canSend}>
        {$translate('theia.send')}
      </button>
      <button class="theia-button theia-button-danger" type="button" onclick={stop} disabled={!canStop}>
        {$translate('theia.stop')}
      </button>
    </div>
  </form>
</div>

<style>
  .theia-agent {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-top: 1px solid var(--border);
    padding-top: 10px;
  }
  .theia-agent h3 {
    margin: 0;
    font-size: 0.95rem;
  }
  .theia-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.88rem;
  }
  .theia-transcript {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 340px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-primary);
    padding: 8px;
  }
  .theia-message {
    border-left: 2px solid var(--border);
    padding-left: 8px;
  }
  .theia-message[data-role='user'] {
    border-left-color: var(--primary);
  }
  .theia-message[data-role='tool'] {
    border-left-color: var(--accent-text);
  }
  .theia-message[data-role='approval'] {
    border-left-color: var(--warning);
  }
  .theia-message-error {
    border-left-color: var(--danger);
  }
  .theia-message-role {
    display: block;
    font-size: 0.72rem;
    font-weight: 600;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  .theia-message-text {
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-primary);
    font-size: 0.88rem;
  }
  .theia-message-detail {
    margin: 4px 0 0;
    max-height: 180px;
    overflow: auto;
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    padding: 6px;
    font-family: var(--font-mono);
    font-size: 0.78rem;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-secondary);
  }
  .theia-approval {
    border: 1px solid var(--warning);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    padding: 10px;
  }
  .theia-approval h3 {
    margin: 0 0 6px;
    font-size: 0.9rem;
  }
  .theia-approval-summary {
    margin: 0 0 4px;
    color: var(--text-primary);
    font-size: 0.88rem;
  }
  .theia-approval-kind {
    margin: 0 0 6px;
    color: var(--text-muted);
    font-size: 0.8rem;
  }
  .theia-approval-args {
    margin: 0 0 8px;
    max-height: 180px;
    overflow: auto;
    border-radius: var(--radius-sm);
    background: var(--bg-primary);
    padding: 8px;
    font-family: var(--font-mono);
    font-size: 0.78rem;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-approval-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .theia-error {
    margin: 0;
    color: var(--danger-text);
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 0.85rem;
  }
  .theia-agent-form {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .theia-agent-input {
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-input);
    color: var(--text-primary);
    padding: 8px 10px;
    font: inherit;
    font-size: 0.88rem;
    resize: vertical;
  }
  .theia-agent-actions {
    display: flex;
    gap: 6px;
  }
  .theia-button {
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 6px 12px;
    font: inherit;
    font-size: 0.85rem;
    cursor: pointer;
  }
  .theia-button:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .theia-button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .theia-button-primary {
    border-color: var(--primary);
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-button-primary:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-button-danger {
    border-color: var(--danger);
    color: var(--danger-text);
  }
  .theia-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
