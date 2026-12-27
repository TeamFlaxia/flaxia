<script lang="ts">
// Theia agent chat: the in-browser, event-sourced agent loop wired to the
// Alpine guest `run_command` tool, approvals and the Wisp model forwarder.
import { onDestroy } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { TheiaAgent } from '../../theia/agent.ts';
import { theiaGuestTools, theiaTicketProvider } from '../../theia/agent-wiring.ts';
import { ApprovalGate, isAlwaysAskKind } from '../../theia/approvals.ts';
import { buildTheiaTranscript } from '../../theia/chat-transcript.ts';
import { SessionLog, type TheiaSessionEvent } from '../../theia/events.ts';
import { streamTheiaChatCompletion, TheiaModelError } from '../../theia/model-client.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';
import type { TheiaPhase } from '../../theia/runtime-types.ts';
import { TheiaToolError, TheiaToolRuntime } from '../../theia/tools.ts';
import type { TheiaApprovalDecision, TheiaApprovalRequest, TheiaProviderCredential } from '../../theia/types.ts';
import TheiaApprovalCard from './TheiaApprovalCard.svelte';
import TheiaChatTranscript from './TheiaChatTranscript.svelte';

let {
  runtime,
  phase,
  credential,
  onEvents,
  pendingPrompt = null,
}: {
  runtime: TheiaRuntime | null;
  phase: TheiaPhase;
  credential: TheiaProviderCredential | null;
  onEvents?: (events: TheiaSessionEvent[]) => void;
  pendingPrompt?: { id: number; text: string } | null;
} = $props();

let input = $state('');
let running = $state(false);
let liveText = $state('');
let errorText = $state<string | null>(null);
let events = $state.raw<TheiaSessionEvent[]>([]);
let pendingApproval = $state.raw<{
  request: TheiaApprovalRequest;
  resolve: (decision: TheiaApprovalDecision) => void;
} | null>(null);
let abortController: AbortController | null = null;
let lastPromptId = -1;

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
  tools: theiaGuestTools(() => runtime?.kernel ?? null),
});
const ticketProvider = theiaTicketProvider();
const agent = new TheiaAgent({
  tools: toolRuntime,
  sessionLog,
  sessionId: 'theia-agent',
  stream: (request) => streamTheiaChatCompletion({ ...request, ticketProvider }),
});

const transcript = $derived(buildTheiaTranscript(events));
const guestRunning = $derived(phase === 'running' && runtime !== null);
const alwaysAsk = $derived(pendingApproval ? isAlwaysAskKind(pendingApproval.request.actionKind) : false);
const hasModel = $derived(Boolean(credential?.defaultModel?.trim()));
const canSend = $derived(!running && credential !== null && hasModel && input.trim().length > 0);
const canStop = $derived(running);

$effect(() => {
  const prompt = pendingPrompt;
  if (!prompt || prompt.id === lastPromptId) return;
  lastPromptId = prompt.id;
  input = prompt.text;
});

function refreshEvents(): void {
  const next = sessionLog.events;
  events = next;
  onEvents?.(next);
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
  {#if !guestRunning}
    <p class="theia-hint theia-hint--soft">{$translate('theia.agent_guest_hint')}</p>
  {/if}
  {#if credential && !hasModel}
    <p class="theia-hint theia-hint--soft">{$translate('theia.model_required_hint')}</p>
  {/if}

  <TheiaChatTranscript entries={transcript} {liveText} {running} />

  {#if pendingApproval}
    <TheiaApprovalCard request={pendingApproval.request} {alwaysAsk} onDecide={decideApproval} />
  {/if}

  {#if errorText}
    <p class="theia-error" role="alert">{$translate('theia.agent_error')}: {errorText}</p>
  {/if}

  <form
    class="theia-composer"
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
      <button class="theia-btn theia-btn--primary" type="submit" disabled={!canSend}>
        {$translate('theia.send')}
      </button>
      <button class="theia-btn theia-btn--danger" type="button" onclick={stop} disabled={!canStop}>
        {$translate('theia.stop')}
      </button>
    </div>
  </form>
</div>

<style>
  .theia-agent {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .theia-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.85rem;
    line-height: 1.45;
  }
  .theia-hint--soft {
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-secondary);
    padding: 8px 12px;
  }
  .theia-error {
    margin: 0;
    border: 1px solid var(--danger);
    border-radius: var(--radius-lg);
    background: var(--danger-soft);
    color: var(--danger-text);
    padding: 8px 12px;
    font-size: 0.85rem;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-composer {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border: 1px solid var(--border);
    border-radius: 22px;
    background: var(--bg-elevated);
    padding: 10px 12px 8px;
    box-shadow: var(--shadow-sm);
  }
  .theia-composer:focus-within {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .theia-agent-input {
    width: 100%;
    min-height: 44px;
    max-height: 160px;
    overflow: auto;
    border: 0;
    background: none;
    color: var(--text-primary);
    padding: 6px 4px;
    font: inherit;
    font-size: 0.95rem;
    line-height: 1.5;
    resize: none;
  }
  .theia-agent-input:focus {
    outline: none;
  }
  .theia-agent-input::placeholder {
    color: var(--text-muted);
  }
  .theia-agent-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  .theia-btn {
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 7px 16px;
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
  }
  .theia-btn:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .theia-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .theia-btn--primary {
    border-color: var(--primary);
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-btn--primary:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-btn--danger {
    border-color: var(--danger);
    color: var(--danger-text);
  }
  .theia-btn--danger:hover:not(:disabled) {
    background: var(--danger-soft);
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
