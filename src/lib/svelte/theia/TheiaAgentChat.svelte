<script lang="ts">
// Theia agent chat: the in-browser, event-sourced agent loop wired to the
// Alpine guest `run_command` tool, approvals and the Wisp model forwarder.
import { onDestroy, onMount } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { TheiaAgent } from '../../theia/agent.ts';
import { theiaGuestTools, theiaTicketProvider } from '../../theia/agent-wiring.ts';
import { ApprovalGate, isAlwaysAskKind } from '../../theia/approvals.ts';
import { buildTheiaTranscript } from '../../theia/chat-transcript.ts';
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
let customPresets = $state.raw<TheiaAgentPreset[]>([]);
let activePresetId = $state(getTheiaActivePresetId() ?? THEIA_BUILTIN_AGENT_PRESETS[0].id);
let selectedModel = $state<string | null>(credentialId ? getTheiaSelectedModel(credentialId) : null);
let pendingApproval = $state.raw<{
  request: TheiaApprovalRequest;
  resolve: (decision: TheiaApprovalDecision) => void;
} | null>(null);
let abortController: AbortController | null = null;
let lastPromptId = -1;
let lastCredentialId: string | null | undefined;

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
const canStop = $derived(running);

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

async function send(): Promise<void> {
  const activeCredential = credential;
  const text = input.trim();
  const model = effectiveModel;
  const preset = activePreset;
  if (!activeCredential || !text || running) return;
  if (!model) {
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
    <div class="theia-composer-toolbar">
      <div class="theia-composer-pickers">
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
      <div class="theia-agent-actions">
        <button class="theia-btn theia-btn--primary" type="submit" disabled={!canSend}>
          {$translate('theia.send')}
        </button>
        <button class="theia-btn theia-btn--danger" type="button" onclick={stop} disabled={!canStop}>
          {$translate('theia.stop')}
        </button>
      </div>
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
  .theia-composer-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .theia-composer-pickers {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1 1 auto;
  }
  .theia-agent-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    margin-left: auto;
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
