<script lang="ts">
// Theia agent chat: the in-browser, event-sourced agent loop wired to the
// Alpine guest `run_command` tool and the Wisp model forwarder.
import { onDestroy, onMount } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import { TheiaAgent } from '../../theia/agent.ts';
import { theiaGuestTools, theiaTicketProvider } from '../../theia/agent-wiring.ts';
import { buildTheiaTranscript } from '../../theia/chat-transcript.ts';
import {
  createConversationQueue as buildConversationQueue,
  type ConversationQueueState,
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
import { theiaSessionIdForThread } from '../../theia/session.ts';
import {
  createDebouncedSessionWriter as buildDebouncedSessionWriter,
  DEFAULT_THREAD_TITLE,
  type DebouncedSessionWriter,
  getStoredActiveThreadId,
  createBrowserTheiaSessionStore as openBrowserTheiaSessionStore,
  setStoredActiveThreadId,
  type TheiaSessionStore,
  type TheiaThreadMeta,
} from '../../theia/session-store.ts';
import { summarizeTheiaTurn } from '../../theia/thinking-timeline.ts';
import {
  buildThreadJsonExport,
  buildThreadMarkdownExport,
  deriveThreadTitle,
  suggestForkTitle,
  threadExportFilename,
} from '../../theia/thread-export.ts';
import {
  createLocalStorageSyncMetaStore as buildLocalStorageSyncMetaStore,
  deleteRemoteTheiaThread,
  pushTheiaThreadWithVault,
  syncTheiaThreadsWithVault,
  type TheiaSyncMetaStore,
  type TheiaSyncStatus,
} from '../../theia/thread-sync.ts';
import { TheiaToolError, TheiaToolRuntime } from '../../theia/tools.ts';
import type { TheiaAgentPreset, TheiaProviderCredential } from '../../theia/types.ts';
import { getVaultKey, getVaultKeyVersion, subscribeVault } from '../../vault/session.ts';
import TheiaBackgroundUpdates from './TheiaBackgroundUpdates.svelte';
import TheiaChatTranscript from './TheiaChatTranscript.svelte';
import TheiaModelPicker from './TheiaModelPicker.svelte';
import TheiaPresetPicker from './TheiaPresetPicker.svelte';
import TheiaThreadsSheet from './TheiaThreadsSheet.svelte';

let {
  runtime,
  phase,
  credential,
  credentialId,
  userId,
  onEvents,
  pendingPrompt = null,
  onViewActivity,
}: {
  runtime: TheiaRuntime | null;
  phase: TheiaPhase;
  credential: TheiaProviderCredential | null;
  credentialId: string | null;
  userId: string;
  onEvents?: (events: TheiaSessionEvent[]) => void;
  pendingPrompt?: { id: number; text: string } | null;
  onViewActivity?: () => void;
} = $props();

let input = $state('');
let running = $state(false);
let liveText = $state('');
let liveThinking = $state('');
let thinkingActive = false;
let errorText = $state<string | null>(null);
let events = $state.raw<TheiaSessionEvent[]>([]);
let optionsOpen = $state(false);
let customPresets = $state.raw<TheiaAgentPreset[]>([]);
let activePresetId = $state(getTheiaActivePresetId() ?? THEIA_BUILTIN_AGENT_PRESETS[0].id);
let selectedModel = $state<string | null>(credentialId ? getTheiaSelectedModel(credentialId) : null);
let updatesDismissed = $state(false);
let turnOutcome = $state<'completed' | 'error' | null>(null);
let turnStats = $state<{ speed: string | null; cache: string | null } | null>(null);
let turnStartedAt = 0;
let abortController: AbortController | null = null;
let stopRequested = false;
let lastPromptId = -1;
let lastCredentialId: string | null | undefined;
let queue = $state<ConversationQueueState>(buildConversationQueue());
let threads = $state.raw<TheiaThreadMeta[]>([]);
let activeThreadId = $state<string | null>(null);
let threadsOpen = $state(false);
let alive = false;
let sessionStore: TheiaSessionStore | null = null;
let sessionWriter: DebouncedSessionWriter | null = null;
let syncStatus = $state<TheiaSyncStatus>('locked');
let syncConflicts = $state(0);
let syncMetaStore: TheiaSyncMetaStore | null = null;
let syncInFlight: Promise<void> | null = null;
let pushTimer: ReturnType<typeof setTimeout> | undefined;
let unsubscribeVault: (() => void) | null = null;
let cachedUiPrompt: string | null = null;

const SESSION_ID = 'theia-agent';
const LONG_TURN_NOTICE_MS = 4000;

async function loadTheiaUiPrompt(): Promise<string> {
  if (cachedUiPrompt === null) {
    const { getTheiaOpenUiPrompt } = await import('../../theia/openui/prompt.ts');
    cachedUiPrompt = getTheiaOpenUiPrompt();
  }
  return cachedUiPrompt;
}

const ticketProvider = theiaTicketProvider();
let sessionLog = new SessionLog();
let toolRuntime = buildToolRuntime(sessionLog);
let agent = buildAgent(sessionLog, toolRuntime);

const transcript = $derived(buildTheiaTranscript(events));
const liveCounts = $derived(summarizeTheiaTurn(events, running));
const activeThread = $derived(threads.find((thread) => thread.id === activeThreadId) ?? null);
const activeThreadTitle = $derived(activeThread?.title?.trim() || $translate('theia.thread_default_title'));
const threadBusy = $derived(running || queue.items.length > 0);
const guestRunning = $derived(phase === 'running' && runtime !== null);
const showUpdates = $derived(!updatesDismissed && turnOutcome !== null);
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

function buildToolRuntime(log: SessionLog): TheiaToolRuntime {
  return new TheiaToolRuntime({
    autoApprove: true,
    events: log,
    sessionId: SESSION_ID,
    tools: theiaGuestTools(() => runtime?.kernel ?? null),
  });
}

function buildAgent(log: SessionLog, tools: TheiaToolRuntime): TheiaAgent {
  return new TheiaAgent({
    tools,
    sessionLog: log,
    sessionId: SESSION_ID,
    stream: (request) => streamTheiaChatCompletion({ ...request, ticketProvider }),
    subagent: {
      // Root (0) + nested child levels; the runner clamps to the parser's
      // depth cap (4) and the transcript bounds the whole step tree at 32.
      maxDepth: 3,
      maxSteps: 4,
      maxPerTurn: 2,
      resolvePreset: (presetId) => {
        const id = presetId?.trim();
        if (!id) return THEIA_BUILTIN_AGENT_PRESETS.find((preset) => preset.id === 'standard') ?? null;
        const builtin = THEIA_BUILTIN_AGENT_PRESETS.find((preset) => preset.id === id);
        if (builtin) return builtin;
        return customPresets.find((preset) => preset.id === id) ?? null;
      },
    },
  });
}

function wireSession(log: SessionLog): void {
  sessionLog = log;
  toolRuntime = buildToolRuntime(log);
  agent = buildAgent(log, toolRuntime);
}

function defaultThreadTitle(): string {
  const translated = $translate('theia.thread_default_title');
  return translated && translated !== 'theia.thread_default_title' ? translated : DEFAULT_THREAD_TITLE;
}

function isDefaultThreadTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return true;
  return trimmed === DEFAULT_THREAD_TITLE || trimmed === defaultThreadTitle();
}

function persistSnapshot(): void {
  if (!alive || !sessionWriter || !activeThreadId) return;
  sessionWriter.queue(activeThreadId, sessionLog.toSnapshot());
  scheduleThreadPush(activeThreadId);
}

async function refreshThreads(): Promise<void> {
  if (!sessionStore) return;
  const next = await sessionStore.list({ includeArchived: true });
  if (!alive) return;
  threads = next;
}

function ensureSyncMetaStore(): TheiaSyncMetaStore {
  if (!syncMetaStore) syncMetaStore = buildLocalStorageSyncMetaStore(userId);
  return syncMetaStore;
}

function hasVaultKey(): boolean {
  return Boolean(getVaultKey() && getVaultKeyVersion());
}

async function runSync(): Promise<void> {
  if (!sessionStore) return;
  if (syncInFlight) return syncInFlight;
  if (!hasVaultKey()) {
    if (alive) syncStatus = 'locked';
    return;
  }
  if (alive) syncStatus = 'syncing';
  const store = sessionStore;
  const task = (async () => {
    try {
      const result = await syncTheiaThreadsWithVault(store, { metaStore: ensureSyncMetaStore() });
      if (!alive) return;
      syncStatus = result.status;
      syncConflicts = result.conflicts;
      await refreshThreads();
      if (result.changedIds.length > 0 && activeThreadId && result.changedIds.includes(activeThreadId) && !threadBusy) {
        const snapshot = await store.load(activeThreadId);
        if (snapshot && alive) {
          wireSession(SessionLog.fromSnapshot(snapshot));
          refreshEvents(false);
        }
      }
    } catch {
      if (alive) syncStatus = 'error';
    }
  })();
  syncInFlight = task;
  try {
    await task;
  } finally {
    if (syncInFlight === task) syncInFlight = null;
  }
}

async function handleSyncNow(): Promise<void> {
  await runSync();
}

function scheduleThreadPush(threadId: string): void {
  if (!hasVaultKey()) {
    if (alive) syncStatus = 'locked';
    return;
  }
  if (pushTimer !== undefined) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = undefined;
    void pushThread(threadId);
  }, 1200);
}

async function pushThread(threadId: string): Promise<void> {
  if (!sessionStore) return;
  if (!hasVaultKey()) {
    if (alive) syncStatus = 'locked';
    return;
  }
  if (syncInFlight) await syncInFlight;
  if (!alive || !sessionStore) return;
  if (alive) syncStatus = 'syncing';
  const store = sessionStore;
  try {
    const result = await pushTheiaThreadWithVault(store, threadId, { metaStore: ensureSyncMetaStore() });
    if (!alive) return;
    if (result.status === 'synced') {
      syncStatus = 'synced';
      return;
    }
    if (
      result.status === 'locked' ||
      result.status === 'stale' ||
      result.status === 'offline' ||
      result.status === 'too_large'
    ) {
      syncStatus = result.status;
      return;
    }
    if (result.conflict) {
      await runSync();
      return;
    }
    syncStatus = 'error';
  } catch {
    if (alive) syncStatus = 'error';
  }
}

async function deleteRemoteThread(threadId: string): Promise<void> {
  const version = getVaultKeyVersion();
  ensureSyncMetaStore().delete(threadId);
  if (!getVaultKey() || !version) {
    if (alive) syncStatus = 'locked';
    return;
  }
  try {
    const result = await deleteRemoteTheiaThread(threadId, version);
    if (!alive || result.status === 'synced') return;
    syncStatus = result.status;
  } catch {
    if (alive) syncStatus = 'error';
  }
}

const titleInFlight = new Set<string>();

async function maybeAutoTitle(threadId: string, threadEvents: readonly TheiaSessionEvent[]): Promise<void> {
  if (!sessionStore || titleInFlight.has(threadId)) return;
  const meta = threads.find((thread) => thread.id === threadId);
  if (!meta || !isDefaultThreadTitle(meta.title)) return;
  const derived = deriveThreadTitle(threadEvents, '');
  if (!derived) return;
  titleInFlight.add(threadId);
  try {
    const renamed = await sessionStore.rename(threadId, derived);
    if (renamed && alive) await refreshThreads();
  } finally {
    titleInFlight.delete(threadId);
  }
}

async function flushSave(threadId?: string): Promise<void> {
  if (!sessionWriter) return;
  await sessionWriter.flush(threadId);
  if (alive) await refreshThreads();
}

async function activateThread(threadId: string, options: { closeSheet?: boolean } = {}): Promise<void> {
  if (!sessionStore) return;
  if (activeThreadId === threadId) {
    if (options.closeSheet !== false) threadsOpen = false;
    return;
  }
  if (running || queue.items.length > 0) return;
  const store = sessionStore;
  await flushSave();
  if (!alive) return;
  const snapshot = await store.load(threadId);
  if (!alive) return;
  let restored: SessionLog;
  try {
    restored = snapshot ? SessionLog.fromSnapshot(snapshot) : new SessionLog();
  } catch {
    restored = new SessionLog();
  }
  errorText = null;
  turnOutcome = null;
  turnStats = null;
  liveText = '';
  wireSession(restored);
  activeThreadId = threadId;
  setStoredActiveThreadId(threadId);
  refreshEvents(false);
  if (options.closeSheet !== false) threadsOpen = false;
}

async function openThread(): Promise<TheiaThreadMeta | null> {
  if (!sessionStore) return null;
  const created = await sessionStore.create({ title: defaultThreadTitle() });
  if (!alive) return created;
  await refreshThreads();
  scheduleThreadPush(created.id);
  return created;
}

async function ensureActiveThread(excludeId?: string): Promise<void> {
  if (!sessionStore) return;
  const next = threads.find((thread) => !thread.archived && thread.id !== excludeId) ?? null;
  if (next) {
    await activateThread(next.id, { closeSheet: false });
    return;
  }
  const created = await openThread();
  if (created) await activateThread(created.id, { closeSheet: false });
}

async function initSessions(): Promise<void> {
  try {
    sessionStore = openBrowserTheiaSessionStore();
    sessionWriter = buildDebouncedSessionWriter(sessionStore, { delayMs: 350 });
    syncMetaStore = buildLocalStorageSyncMetaStore(userId);
    await runSync();
    if (!alive) return;
    await refreshThreads();
    if (!alive) return;
    const stored = getStoredActiveThreadId();
    let targetId: string | null =
      stored && threads.some((thread) => thread.id === stored && !thread.archived) ? stored : null;
    if (!targetId) targetId = threads.find((thread) => !thread.archived)?.id ?? null;
    if (!targetId) {
      const created = await openThread();
      if (!alive) return;
      targetId = created?.id ?? null;
    }
    if (!targetId) return;
    await activateThread(targetId, { closeSheet: false });
  } catch {
    // Keep the current in-memory chat working when storage cannot initialize.
    sessionStore = null;
    sessionWriter = null;
  }
}

async function handleNewThread(): Promise<void> {
  if (!sessionStore || threadBusy) return;
  await flushSave();
  if (!alive) return;
  const created = await openThread();
  if (!created) return;
  await activateThread(created.id);
}

async function handleSelectThread(id: string): Promise<void> {
  await activateThread(id);
}

async function handleRenameThread(id: string, title: string): Promise<void> {
  if (!sessionStore) return;
  const trimmed = title.trim();
  if (!trimmed) return;
  const renamed = await sessionStore.rename(id, trimmed);
  if (renamed && alive) {
    await refreshThreads();
    scheduleThreadPush(id);
  }
}

async function handleArchiveThread(id: string, archived: boolean): Promise<void> {
  if (!sessionStore || threadBusy) return;
  await flushSave();
  if (!alive) return;
  const updated = await sessionStore.archive(id, archived);
  if (!updated || !alive) return;
  await refreshThreads();
  if (!alive) return;
  scheduleThreadPush(id);
  if (archived && activeThreadId === id) await ensureActiveThread(id);
}

async function handleDeleteThread(id: string): Promise<void> {
  if (!sessionStore || threadBusy) return;
  sessionWriter?.cancel(id);
  const deletingActive = activeThreadId === id;
  const deleted = await sessionStore.delete(id);
  if (!deleted) return;
  void deleteRemoteThread(id);
  if (!alive) return;
  await refreshThreads();
  if (!alive) return;
  if (deletingActive) {
    activeThreadId = null;
    setStoredActiveThreadId(null);
    wireSession(new SessionLog());
    refreshEvents(false);
    await ensureActiveThread(id);
  }
}

async function handleForkThread(id: string): Promise<void> {
  if (!sessionStore || threadBusy) return;
  if (id === activeThreadId) await flushSave();
  if (!alive) return;
  const source = threads.find((thread) => thread.id === id);
  const base = source?.title?.trim() || defaultThreadTitle();
  const translatedSuffix = $translate('theia.thread_fork_suffix');
  const suffix = translatedSuffix && translatedSuffix !== 'theia.thread_fork_suffix' ? translatedSuffix : ' (copy)';
  const forked = await sessionStore.fork(id, { title: suggestForkTitle(base, suffix) });
  if (!forked || !alive) return;
  await refreshThreads();
  if (!alive) return;
  scheduleThreadPush(forked.id);
  await activateThread(forked.id);
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function handleExportThread(id: string, format: 'json' | 'markdown'): Promise<void> {
  if (!sessionStore) return;
  if (id === activeThreadId) await flushSave();
  if (!sessionStore) return;
  const data = await sessionStore.export(id);
  if (!data) return;
  if (format === 'json') {
    downloadTextFile(threadExportFilename(data.meta, 'json'), buildThreadJsonExport(data), 'application/json');
    return;
  }
  downloadTextFile(threadExportFilename(data.meta, 'md'), buildThreadMarkdownExport(data), 'text/markdown');
}

onMount(() => {
  alive = true;
  refreshPresets();
  syncMetaStore = buildLocalStorageSyncMetaStore(userId);
  unsubscribeVault = subscribeVault(() => {
    if (!alive) return;
    if (!getVaultKey()) {
      syncStatus = 'locked';
      return;
    }
    if (sessionStore) void runSync();
  });
  window.addEventListener(THEIA_PRESETS_EVENT, refreshPresets);
  const flushOnExit = () => {
    void flushSave();
  };
  window.addEventListener('pagehide', flushOnExit);
  window.addEventListener('beforeunload', flushOnExit);
  void initSessions();
  return () => {
    alive = false;
    unsubscribeVault?.();
    unsubscribeVault = null;
    if (pushTimer !== undefined) {
      clearTimeout(pushTimer);
      pushTimer = undefined;
    }
    window.removeEventListener(THEIA_PRESETS_EVENT, refreshPresets);
    window.removeEventListener('pagehide', flushOnExit);
    window.removeEventListener('beforeunload', flushOnExit);
    const writer = sessionWriter;
    sessionWriter = null;
    sessionStore = null;
    void writer?.flush();
  };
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

function refreshEvents(save = true): void {
  const next = sessionLog.events;
  events = next;
  onEvents?.(next);
  if (!save) return;
  persistSnapshot();
  if (alive && activeThreadId) void maybeAutoTitle(activeThreadId, next);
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
  liveThinking = '';
  thinkingActive = false;
  optionsOpen = false;
  turnOutcome = null;
  turnStats = null;
  updatesDismissed = false;
  turnStartedAt = Date.now();
  const controller = new AbortController();
  abortController = controller;
  let failed = false;
  try {
    const uiPrompt = preset.ui !== false ? await loadTheiaUiPrompt() : undefined;
    const result = await agent.runTurn({
      userText: text,
      credential: activeCredential,
      model,
      systemPrompt: preset.systemPrompt,
      allowedTools: preset.tools,
      maxSteps: preset.maxSteps,
      ...(uiPrompt ? { uiPrompt } : {}),
      sessionId: theiaSessionIdForThread(activeThreadId),
      signal: controller.signal,
      onTextDelta: (delta) => {
        liveText += delta;
      },
      onThinkingDelta: (delta) => {
        thinkingActive = true;
        liveThinking += delta;
      },
      onEvent: (event) => {
        refreshEvents();
        if (event.type === 'assistant/message') {
          liveText = '';
          if (thinkingActive) {
            liveThinking = '';
            thinkingActive = false;
          }
        }
      },
    });
    if (result.usage) {
      const outputTokens = result.usage.outputTokens ?? 0;
      const inputTokens = result.usage.inputTokens ?? 0;
      const modelMs = result.modelMs ?? 0;
      const speed = outputTokens > 0 && modelMs > 0 ? (outputTokens / (modelMs / 1000)).toFixed(1) : null;
      const cachedInputTokens = result.usage.cachedInputTokens;
      const cache =
        cachedInputTokens !== undefined && inputTokens > 0
          ? String(Math.max(0, Math.min(100, Math.round((cachedInputTokens / inputTokens) * 100))))
          : null;
      turnStats = { speed, cache };
    } else {
      turnStats = null;
    }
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
    liveThinking = '';
    thinkingActive = false;
    abortController = null;
    refreshEvents();
    const wasStopped = stopRequested;
    stopRequested = false;
    if (failed) {
      turnOutcome = 'error';
      updatesDismissed = false;
      queue = pauseQueue(queue);
    } else if (wasStopped) {
      queue = pauseQueue(queue);
    } else if (Date.now() - turnStartedAt >= LONG_TURN_NOTICE_MS) {
      turnOutcome = 'completed';
      updatesDismissed = false;
    }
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

function handleUiAssistant(text: string): void {
  const message = text.trim();
  if (!message) return;
  if (running || queue.paused) {
    queue = enqueueMessage(queue, message);
    return;
  }
  if (queue.items.length > 0) {
    queue = enqueueMessage(queue, message);
    pumpQueue();
    return;
  }
  if (!credential) return;
  if (!effectiveModel) {
    errorText = $translate('theia.model_required_hint');
    return;
  }
  void startTurn(message);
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
  abortController?.abort();
}

onDestroy(() => {
  abortController?.abort();
});
</script>

<div class="theia-agent">
  <div class="theia-thread-bar">
    <span class="theia-thread-current" title={activeThreadTitle}>{activeThreadTitle}</span>
    <button
      class="theia-threads-btn"
      type="button"
      onclick={() => (threadsOpen = true)}
      aria-label={$translate('theia.threads_button')}
      title={$translate('theia.threads_button')}
      aria-haspopup="dialog"
      aria-expanded={threadsOpen}
    >
      <span class="theia-threads-glyph" aria-hidden="true"></span>
      <span>{$translate('theia.threads_button')}</span>
    </button>
  </div>
  {#if showUpdates}
    <TheiaBackgroundUpdates
      {turnOutcome}
      onView={onViewActivity}
      onDismiss={() => (updatesDismissed = true)}
    />
  {/if}
  <TheiaChatTranscript
    entries={transcript}
    {liveText}
    {running}
    {liveThinking}
    liveThoughts={liveCounts.thoughts}
    liveTools={liveCounts.tools}
    onUiAssistant={handleUiAssistant}
  />
  {#if turnStats}
    <div class="theia-turn-stats" role="status" aria-live="polite">
      {$translate('theia.stats_speed', { speed: turnStats.speed ?? '—' })} · {$translate(
        'theia.stats_cache',
        { rate: turnStats.cache ?? '—' },
      )}
    </div>
  {/if}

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
          sessionId={theiaSessionIdForThread(activeThreadId)}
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

  <TheiaThreadsSheet
    open={threadsOpen}
    {threads}
    {activeThreadId}
    busy={threadBusy}
    {syncStatus}
    {syncConflicts}
    onClose={() => (threadsOpen = false)}
    onNew={handleNewThread}
    onSelect={handleSelectThread}
    onRename={handleRenameThread}
    onArchive={handleArchiveThread}
    onDelete={handleDeleteThread}
    onFork={handleForkThread}
    onExport={handleExportThread}
    onSyncNow={handleSyncNow}
  />
</div>

<style>
  .theia-agent {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .theia-thread-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
    padding: 0 2px;
  }
  .theia-turn-stats {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
    padding: 0 8px;
    color: var(--text-muted);
    font-size: 0.68rem;
    line-height: 1.3;
  }
  .theia-thread-current {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-secondary);
    font-size: 0.8rem;
    font-weight: 600;
    line-height: 1.3;
  }
  .theia-threads-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-primary);
    padding: 6px 12px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    line-height: 1.2;
    cursor: pointer;
    transition:
      background var(--duration-fast) var(--ease-standard),
      color var(--duration-fast) var(--ease-standard);
  }
  .theia-threads-btn:hover {
    background: var(--bg-hover);
  }
  .theia-threads-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-threads-glyph {
    position: relative;
    display: block;
    width: 14px;
    height: 12px;
  }
  .theia-threads-glyph::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    width: 14px;
    height: 2px;
    border-radius: 2px;
    background: currentColor;
    box-shadow:
      0 5px 0 currentColor,
      0 10px 0 currentColor;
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
