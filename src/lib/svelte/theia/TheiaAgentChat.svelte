<script lang="ts">
// Theia agent chat: the in-browser, event-sourced agent loop wired to the
// Alpine guest `run_command` tool, approvals and the Wisp model forwarder.
import { onDestroy, onMount } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import { TheiaAgent } from '../../theia/agent.ts';
import { theiaGuestTools, theiaTicketProvider } from '../../theia/agent-wiring.ts';
import { ApprovalGate, isAlwaysAskKind } from '../../theia/approvals.ts';
import { buildTheiaTranscript } from '../../theia/chat-transcript.ts';
import {
  type ConversationQueueState,
  createConversationQueue,
  enqueueMessage,
  pauseQueue,
  removeQueuedMessage,
  resumeQueue,
  shouldDrainQueue,
  takeNextQueuedMessage,
} from '../../theia/conversation-queue.ts';
import { SessionLog, type TheiaSessionEvent } from '../../theia/events.ts';
import { streamTheiaChatCompletion, TheiaModelError } from '../../theia/model-client.ts';
import {
  getTheiaActivePresetId,
  getTheiaSelectedModel,
  setTheiaActivePresetId,
  setTheiaSelectedModel,
} from '../../theia/prefs.ts';
import {
  loadTheiaCustomPresets,
  resolveTheiaAgentPreset,
  THEIA_BUILTIN_AGENT_PRESETS,
  THEIA_PRESETS_EVENT,
} from '../../theia/presets.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';
import type { TheiaPhase } from '../../theia/runtime-types.ts';
import { TheiaToolError, TheiaToolRuntime } from '../../theia/tools.ts';
import type {
  TheiaAgentPreset,
  TheiaApprovalDecision,
  TheiaApprovalRequest,
  TheiaProviderCredential,
} from '../../theia/types.ts';
import TheiaApprovalCard from './TheiaApprovalCard.svelte';
import TheiaChatTranscript from './TheiaChatTranscript.svelte';
import TheiaModelPicker from './TheiaModelPicker.svelte';
import TheiaPresetPicker from './TheiaPresetPicker.svelte';

let {
  runtime,
  phase,
  credential,
  credentialId,
  userId,
  onEvents,
  pendingPrompt = null,
}: {
  runtime: TheiaRuntime | null;
  phase: TheiaPhase;
  credential: TheiaProviderCredential | null;
  credentialId: string | null;
  userId: string;
  onEvents?: (events: TheiaSessionEvent[]) => void;
  pendingPrompt?: { id: number; text: string } | null;
} = $props();

let input = $state('');
let running = $state(false);
let liveText = $state('');
let errorText = $state<string | null>(null);
let events = $state.raw<TheiaSessionEvent[]>([]);
let optionsOpen = $state(false);
let customPresets = $state.raw<TheiaAgentPreset[]>([]);
let activePresetId = $state(getTheiaActivePresetId() ?? THEIA_BUILTIN_AGENT_PRESETS[0].id);
let selectedModel = $state<string | null>(credentialId ? getTheiaSelectedModel(credentialId) : null);
let pendingApproval = $state.raw<{
  request: TheiaApprovalRequest;
  resolve: (decision: TheiaApprovalDecision) => void;
} | null>(null);
let abortController: AbortController | null = null;
let stopRequested = false;
let lastPromptId = -1;
let lastCredentialId: string | null | undefined;
let queue = $state<ConversationQueueState>(createConversationQueue());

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
const activePreset = $derived(resolveTheiaAgentPreset(activePresetId, customPresets));
const effectiveModel = $derived(
  (selectedModel?.trim() || activePreset.model?.trim() || credential?.defaultModel?.trim() || '').trim(),
);
const hasModel = $derived(effectiveModel.length > 0);
const canSend = $derived(!running && credential !== null && hasModel && input.trim().length > 0);

$effect(() => {
  if (credentialId === lastCredentialId) return;
  lastCredentialId = credentialId;
  selectedModel = credentialId ? getTheiaSelectedModel(credentialId) : null;
});

$effect(() => {
  const prompt = pendingPrompt;
  if (!prompt || prompt.id === lastPromptId) return;
  lastPromptId = prompt.id;
  input = prompt.text;
});

function refreshPresets(): void {
  customPresets = loadTheiaCustomPresets(userId);
  const exists =
    THEIA_BUILTIN_AGENT_PRESETS.some((preset) => preset.id === activePresetId) ||
    customPresets.some((preset) => preset.id === activePresetId);
  if (!exists) {
    activePresetId = THEIA_BUILTIN_AGENT_PRESETS[0].id;
    setTheiaActivePresetId(activePresetId);
  }
}

onMount(() => {
  refreshPresets();
  window.addEventListener(THEIA_PRESETS_EVENT, refreshPresets);
  return () => window.removeEventListener(THEIA_PRESETS_EVENT, refreshPresets);
});

function selectPreset(preset: TheiaAgentPreset): void {
  activePresetId = preset.id;
  setTheiaActivePresetId(preset.id);
  if (preset.model?.trim()) selectModel(preset.model);
}

function selectModel(nextModel: string): void {
  const trimmed = nextModel.trim();
  if (!trimmed) return;
  selectedModel = trimmed;
  if (credentialId) setTheiaSelectedModel(credentialId, trimmed);
}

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

async function startTurn(text: string): Promise<void> {
  const activeCredential = credential;
  const model = effectiveModel;
  const preset = activePreset;
  if (!activeCredential) return;
  if (!model) {
    errorText = $translate('theia.model_required_hint');
    queue = pauseQueue(queue);
    return;
  }
  running = true;
  stopRequested = false;
  errorText = null;
  liveText = '';
  optionsOpen = false;
  const controller = new AbortController();
  abortController = controller;
  let failed = false;
  try {
    await agent.runTurn({
      userText: text,
      credential: activeCredential,
      model,
      systemPrompt: preset.systemPrompt,
      allowedTools: preset.tools,
      maxSteps: preset.maxSteps,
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
    failed = true;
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
    const wasStopped = stopRequested;
    stopRequested = false;
    if (failed || wasStopped) queue = pauseQueue(queue);
    pumpQueue();
  }
}

function pumpQueue(): void {
  if (!shouldDrainQueue(queue, running)) return;
  if (!credential) return;
  if (!effectiveModel) {
    errorText = $translate('theia.model_required_hint');
    queue = pauseQueue(queue);
    return;
  }
  const next = takeNextQueuedMessage(queue);
  queue = next.state;
  if (next.item) void startTurn(next.item.text);
}

function submit(): void {
  const text = input.trim();
  if (!text) return;
  if (running || queue.paused) {
    queue = enqueueMessage(queue, text);
    input = '';
    return;
  }
  if (queue.items.length > 0) {
    queue = enqueueMessage(queue, text);
    input = '';
    pumpQueue();
    return;
  }
  if (!credential) return;
  if (!effectiveModel) {
    errorText = $translate('theia.model_required_hint');
    return;
  }
  input = '';
  void startTurn(text);
}

function removeFromQueue(id: number): void {
  queue = removeQueuedMessage(queue, id);
}

function resumeQueued(): void {
  queue = resumeQueue(queue);
  pumpQueue();
}

function stop(): void {
  stopRequested = true;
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
  <TheiaChatTranscript entries={transcript} {liveText} {running} />

  {#if !guestRunning}
    <p class="theia-hint theia-hint--soft">{$translate('theia.agent_guest_hint')}</p>
  {/if}
  {#if credential && !hasModel}
    <p class="theia-hint">
      {$translate('theia.model_required_hint')}
      <button class="theia-hint-btn" type="button" onclick={() => (optionsOpen = true)}>
        {$translate('theia.choose_model')}
      </button>
    </p>
  {/if}

  {#if pendingApproval}
    <TheiaApprovalCard request={pendingApproval.request} {alwaysAsk} onDecide={decideApproval} />
  {/if}

  {#if errorText}
    <p class="theia-error" role="alert">{$translate('theia.agent_error')}: {errorText}</p>
  {/if}

  {#if optionsOpen}
    <div class="theia-composer-options" role="group" aria-label={$translate('theia.composer_options')}>
      <TheiaPresetPicker {userId} activePresetId={activePreset.id} disabled={running} onSelect={selectPreset} />
      {#if credential}
        <TheiaModelPicker
          {credentialId}
          {credential}
          model={effectiveModel}
          {ticketProvider}
          disabled={running}
          onSelect={selectModel}
        />
      {/if}
    </div>
  {/if}

  {#if queue.items.length > 0}
    <div
      class="theia-queue"
      class:theia-queue--paused={queue.paused}
      role="region"
      aria-label={$translate('theia.queued_messages')}
    >
      <div class="theia-queue-header">
        <span class="theia-queue-heading">{$translate('theia.queued_messages')}</span>
        {#if queue.paused}
          <button class="theia-queue-resume" type="button" onclick={resumeQueued}>
            {$translate('theia.send_queued_messages')}
          </button>
        {/if}
      </div>
      <ul class="theia-queue-list">
        {#each queue.items as item (item.id)}
          <li class="theia-queue-item">
            <span class="theia-queue-text">{item.text}</span>
            <button
              class="theia-queue-remove"
              type="button"
              onclick={() => removeFromQueue(item.id)}
              aria-label={$translate('theia.queue_remove', { text: item.text })}
              title={$translate('theia.queue_remove', { text: item.text })}
            >
              <span aria-hidden="true">{@html iconMarkup('close', { width: '14', height: '14' })}</span>
            </button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  <form
    class="theia-composer"
    onsubmit={(event) => {
      event.preventDefault();
      submit();
    }}
  >
    <button
      class="theia-plus-btn"
      class:is-open={optionsOpen}
      type="button"
      aria-expanded={optionsOpen}
      aria-label={$translate('theia.composer_options')}
      title={$translate('theia.composer_options')}
      onclick={() => (optionsOpen = !optionsOpen)}
    >
      <span class="theia-plus-glyph" aria-hidden="true"></span>
    </button>
    <label class="theia-sr-only" for="theia-agent-input">{$translate('theia.agent')}</label>
    <textarea
      id="theia-agent-input"
      class="theia-agent-input"
      bind:value={input}
      placeholder={$translate('theia.message_placeholder')}
      rows="1"
      onkeydown={(event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          submit();
        }
      }}
    ></textarea>
    {#if running}
      <button
        class="theia-send-btn theia-send-btn--stop"
        type="button"
        onclick={stop}
        aria-label={$translate('theia.stop')}
        title={$translate('theia.stop')}
      >
        <span class="theia-stop-glyph" aria-hidden="true"></span>
      </button>
    {:else}
      <button
        class="theia-send-btn"
        type="submit"
        disabled={!canSend}
        aria-label={$translate('theia.send')}
        title={$translate('theia.send')}
      >
        <span aria-hidden="true">{@html iconMarkup('send', { width: '18', height: '18' })}</span>
      </button>
    {/if}
  </form>
</div>

<style>
  .theia-agent {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .theia-hint {
    margin: 0;
    align-self: center;
    max-width: 420px;
    color: var(--text-muted);
    font-size: 0.82rem;
    line-height: 1.45;
    text-align: center;
  }
  .theia-hint-btn {
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-primary);
    padding: 4px 12px;
    margin-left: 4px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
  }
  .theia-hint-btn:hover {
    background: var(--bg-hover);
  }
  .theia-error {
    margin: 0;
    border-radius: 18px;
    background: var(--danger-soft);
    color: var(--danger-text);
    padding: 10px 14px;
    font-size: 0.85rem;
    line-height: 1.45;
    text-align: center;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-queue {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 180px;
    overflow-y: auto;
    border: 1px solid var(--border);
    border-radius: 18px;
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 8px 10px;
    font-size: 0.85rem;
  }
  .theia-queue--paused {
    border-style: dashed;
    background: var(--bg-tertiary);
    color: var(--text-muted);
  }
  .theia-queue-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .theia-queue-heading {
    color: var(--text-secondary);
    font-size: 0.78rem;
    font-weight: 600;
  }
  .theia-queue--paused .theia-queue-heading {
    color: var(--text-muted);
  }
  .theia-queue-resume {
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--primary);
    color: var(--primary-fg);
    padding: 4px 10px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
    transition: background var(--duration-fast) var(--ease-standard);
  }
  .theia-queue-resume:hover {
    background: var(--primary-hover);
  }
  .theia-queue-resume:focus-visible,
  .theia-queue-remove:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-queue-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .theia-queue-item {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    border-radius: 12px;
    background: var(--bg-tertiary);
    padding: 6px 8px;
  }
  .theia-queue--paused .theia-queue-item {
    background: var(--bg-elevated);
  }
  .theia-queue-text {
    flex: 1;
    min-width: 0;
    line-height: 1.4;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .theia-queue-remove {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: var(--radius-pill);
    background: none;
    color: var(--text-secondary);
    cursor: pointer;
    transition:
      background var(--duration-fast) var(--ease-standard),
      color var(--duration-fast) var(--ease-standard);
  }
  .theia-queue-remove:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-composer-options {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    align-self: flex-start;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    padding: 5px;
  }
  .theia-composer {
    display: flex;
    align-items: flex-end;
    gap: 6px;
    border: 1px solid var(--border);
    border-radius: 28px;
    background: var(--bg-elevated);
    padding: 6px;
    box-shadow: var(--shadow-sm);
  }
  .theia-composer:focus-within {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .theia-plus-btn,
  .theia-send-btn {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-secondary);
    cursor: pointer;
    transition:
      background var(--duration-fast) var(--ease-standard),
      color var(--duration-fast) var(--ease-standard);
  }
  .theia-plus-btn:hover,
  .theia-plus-btn.is-open {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-plus-btn:focus-visible,
  .theia-send-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-plus-glyph {
    position: relative;
    width: 14px;
    height: 14px;
  }
  .theia-plus-glyph::before,
  .theia-plus-glyph::after {
    content: '';
    position: absolute;
    border-radius: 2px;
    background: currentColor;
  }
  .theia-plus-glyph::before {
    left: 6px;
    top: 0;
    width: 2px;
    height: 14px;
  }
  .theia-plus-glyph::after {
    left: 0;
    top: 6px;
    width: 14px;
    height: 2px;
  }
  .theia-send-btn {
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-send-btn:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-send-btn:disabled {
    background: var(--bg-tertiary);
    color: var(--text-muted);
    opacity: 0.7;
    cursor: not-allowed;
  }
  .theia-send-btn--stop {
    background: var(--bg-tertiary);
    color: var(--text-primary);
  }
  .theia-send-btn--stop:hover {
    background: var(--bg-hover);
  }
  .theia-stop-glyph {
    width: 10px;
    height: 10px;
    border-radius: 2px;
    background: currentColor;
  }
  .theia-agent-input {
    flex: 1;
    min-width: 0;
    min-height: 24px;
    max-height: 120px;
    overflow: auto;
    border: 0;
    background: none;
    color: var(--text-primary);
    padding: 9px 2px;
    font: inherit;
    font-size: 0.95rem;
    line-height: 1.45;
    resize: none;
  }
  .theia-agent-input:focus {
    outline: none;
  }
  .theia-agent-input::placeholder {
    color: var(--text-muted);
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
