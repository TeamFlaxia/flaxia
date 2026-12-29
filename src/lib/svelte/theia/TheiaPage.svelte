<script lang="ts">
// Theia workspace page: a calm, Muse-like chat shell. The Alpine workspace
// boots automatically (unless disabled in Settings > Theia); a compact icon
// pill switches Chat, Activity, Goals and Apps while every panel stays
// mounted so the live session and events survive tab switches. The tab bar
// stays at the top because Flaxia's own bottom navigation lives below.
import { onMount } from 'svelte';
import { isCrowdNodeRunning, startCrowdNode, stopCrowdNode } from '../../crowd-node.ts';
import { translate } from '../../i18n-svelte.ts';
import { type IconName, iconMarkup } from '../../icons.ts';
import { navigate } from '../../navigation.ts';
import type { TheiaSessionEvent } from '../../theia/events.ts';
import { getTheiaAutoLoadEnabled, THEIA_AUTO_LOAD_EVENT } from '../../theia/prefs.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';
import type { TheiaPhase, TheiaStatus } from '../../theia/runtime-types.ts';
import type { TheiaProviderCredential } from '../../theia/types.ts';
import TheiaActivityPanel from './TheiaActivityPanel.svelte';
import TheiaAgentPanel from './TheiaAgentPanel.svelte';
import TheiaAppsPanel from './TheiaAppsPanel.svelte';
import TheiaFrostCloud from './TheiaFrostCloud.svelte';
import TheiaGoalsPanel from './TheiaGoalsPanel.svelte';

let { currentUser }: { currentUser: { id: string; username: string } } = $props();

type TheiaTab = 'chat' | 'activity' | 'goals' | 'apps';

interface TheiaTabSpec {
  id: TheiaTab;
  labelKey: string;
  icon: IconName;
}

interface HeaderStatus {
  key: string;
  tone: 'ready' | 'starting' | 'danger' | 'warn' | 'idle';
  needsSettings: boolean;
}

const TABS: readonly TheiaTabSpec[] = [
  { id: 'chat', labelKey: 'theia.tab_chat', icon: 'reply' },
  { id: 'activity', labelKey: 'theia.tab_activity', icon: 'poll' },
  { id: 'goals', labelKey: 'theia.tab_goals', icon: 'flag' },
  { id: 'apps', labelKey: 'theia.tab_apps', icon: 'wrench' },
];

function headerStatusFor(phase: TheiaPhase, autoLoadEnabled: boolean): HeaderStatus {
  if (phase === 'running') return { key: 'theia.header_ready', tone: 'ready', needsSettings: false };
  if (phase === 'unsupported') return { key: 'theia.header_unsupported', tone: 'danger', needsSettings: true };
  if (phase === 'error') return { key: 'theia.header_error', tone: 'danger', needsSettings: true };
  if (phase === 'checking' || phase === 'booting' || phase === 'starting') {
    return { key: 'theia.header_starting', tone: 'starting', needsSettings: false };
  }
  if (phase === 'stopping' || phase === 'stopped') {
    return { key: 'theia.header_stopped', tone: 'idle', needsSettings: false };
  }
  if (!autoLoadEnabled) return { key: 'theia.header_auto_load_off', tone: 'warn', needsSettings: true };
  return { key: 'theia.header_starting', tone: 'starting', needsSettings: false };
}

let status = $state<TheiaStatus>({ phase: 'idle', message: '' });
let notice = $state<string | null>(null);
let runtime = $state.raw<TheiaRuntime | null>(null);
let autoLoadEnabled = $state(getTheiaAutoLoadEnabled());
let activeTab = $state<TheiaTab>('chat');
let events = $state.raw<TheiaSessionEvent[]>([]);
let credential = $state.raw<TheiaProviderCredential | null>(null);
let pendingPrompt = $state<{ id: number; text: string } | null>(null);
let promptSeq = 0;

const running = $derived(status.phase === 'running');
const headerStatus = $derived(headerStatusFor(status.phase, autoLoadEnabled));
const statusMessage = $derived(
  status.message ||
    (status.phase === 'idle' && autoLoadEnabled
      ? $translate('theia.workspace_starting')
      : $translate('theia.status_idle')),
);
const runtimeError = $derived(status.phase === 'error' || status.phase === 'unsupported');

function openSettings(): void {
  void navigate('/settings?category=theia');
}

function goHome(): void {
  void navigate('/home');
}

function selectTab(tab: TheiaTab): void {
  activeTab = tab;
}

function onTabKeydown(event: KeyboardEvent, index: number): void {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') {
    return;
  }
  event.preventDefault();
  let next = index;
  if (event.key === 'ArrowRight') next = (index + 1) % TABS.length;
  else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = TABS.length - 1;
  const target = TABS[next];
  if (!target) return;
  activeTab = target.id;
  const tablist = (event.currentTarget as HTMLElement).closest('[role="tablist"]');
  tablist?.querySelector<HTMLButtonElement>(`#theia-tab-${target.id}`)?.focus();
}

function handleEvents(next: TheiaSessionEvent[]): void {
  events = next;
}

function handleCredential(next: TheiaProviderCredential | null): void {
  credential = next;
}

function askTheiaToPlan(prompt: string): void {
  promptSeq += 1;
  pendingPrompt = { id: promptSeq, text: prompt };
  activeTab = 'chat';
}

onMount(() => {
  let disposed = false;
  // The Crowd browser node runs a multi-gigabyte WASM memory probe and its own
  // workers; on the isolated /theia page it competes with the Alpine kernel.
  // Pause it while Theia is mounted and restore it if it was running before.
  const crowdWasRunning = isCrowdNodeRunning();
  if (crowdWasRunning) stopCrowdNode();
  const onAutoLoad = (event: Event) => {
    const detail = (event as CustomEvent<boolean>).detail;
    autoLoadEnabled = typeof detail === 'boolean' ? detail : getTheiaAutoLoadEnabled();
  };
  window.addEventListener(THEIA_AUTO_LOAD_EVENT, onAutoLoad);
  void (async () => {
    const [{ TheiaRuntime: Runtime }, { theiaImageUrl, theiaWispServers }] = await Promise.all([
      import('../../theia/runtime.ts'),
      import('../../theia/config.ts'),
    ]);
    if (disposed) return;
    const instance = new Runtime({
      accountId: currentUser.id,
      imageUrl: theiaImageUrl(),
      wispServers: theiaWispServers(),
      onStatus: (next) => {
        status = next;
      },
      onNotice: (message) => {
        notice = message;
      },
    });
    runtime = instance;
    const autoLoad = getTheiaAutoLoadEnabled();
    autoLoadEnabled = autoLoad;
    if (autoLoad) void instance.boot();
  })();
  return () => {
    disposed = true;
    window.removeEventListener(THEIA_AUTO_LOAD_EVENT, onAutoLoad);
    const active = runtime;
    runtime = null;
    void active?.dispose();
    if (crowdWasRunning) startCrowdNode();
  };
});
</script>

<section class="theia-page" aria-label={$translate('theia.title')}>
  <header class="theia-header">
    <button class="theia-round-btn" type="button" onclick={goHome} aria-label={$translate('nav.home')} title={$translate('nav.home')}>
      <span aria-hidden="true">{@html iconMarkup('home', { width: '19', height: '19' })}</span>
    </button>
    <div class="theia-agent-head">
      <button
        class="theia-avatar"
        type="button"
        onclick={() => selectTab('activity')}
        aria-label={$translate('theia.avatar_open_activity')}
        title={$translate('theia.avatar_open_activity')}
      >
        <TheiaFrostCloud size={50} />
        <span class="theia-live-dot" data-tone={headerStatus.tone} aria-hidden="true"></span>
      </button>
      <h1 class="theia-agent-name">Theia</h1>
      <span class="theia-sr-only" role="status" aria-live="polite">{$translate(headerStatus.key)}</span>
    </div>
    <button class="theia-pill-action" type="button" onclick={openSettings}>
      {$translate('theia.settings_pill')}
    </button>
  </header>

  <div class="theia-tabs" role="tablist" aria-label={$translate('theia.title')}>
    {#each TABS as tab, index (tab.id)}
      <button
        type="button"
        class="theia-tab"
        class:is-active={activeTab === tab.id}
        id={`theia-tab-${tab.id}`}
        role="tab"
        aria-selected={activeTab === tab.id}
        aria-controls={`theia-tabpanel-${tab.id}`}
        aria-label={$translate(tab.labelKey)}
        title={$translate(tab.labelKey)}
        tabindex={activeTab === tab.id ? 0 : -1}
        onclick={() => selectTab(tab.id)}
        onkeydown={(event) => onTabKeydown(event, index)}
      >
        <span class="theia-tab-icon" aria-hidden="true">{@html iconMarkup(tab.icon, { width: '19', height: '19' })}</span>
      </button>
    {/each}
  </div>

  {#if notice}
    <p class="theia-notice" role="note">{notice}</p>
  {/if}

  {#if runtimeError}
    <div class="theia-notice-row" role="status">
      <span class="theia-notice-text">{$translate(headerStatus.key)}</span>
      {#if status.message}
        <span class="theia-notice-text">{$translate('theia.agent_error')}: {statusMessage}</span>
      {/if}
      <button class="theia-link-pill" type="button" onclick={openSettings}>
        {$translate('theia.open_settings')}
      </button>
    </div>
  {/if}

  {#if !autoLoadEnabled}
    <div class="theia-notice-row" role="note">
      <span class="theia-notice-text">{$translate('theia.auto_load_disabled_hint')}</span>
      <button class="theia-link-pill" type="button" onclick={openSettings}>
        {$translate('theia.open_settings')}
      </button>
    </div>
  {/if}

  <div class="theia-tab-panels">
    <div
      id="theia-tabpanel-chat"
      class="theia-tab-panel theia-tab-panel--chat"
      role="tabpanel"
      aria-labelledby="theia-tab-chat"
      hidden={activeTab !== 'chat'}
    >
      <TheiaAgentPanel
        {runtime}
        phase={status.phase}
        userId={currentUser.id}
        onEvents={handleEvents}
        {pendingPrompt}
        onCredentialChange={handleCredential}
        onViewActivity={() => selectTab('activity')}
      />
    </div>

    <div
      id="theia-tabpanel-activity"
      class="theia-tab-panel"
      role="tabpanel"
      aria-labelledby="theia-tab-activity"
      hidden={activeTab !== 'activity'}
    >
      <TheiaActivityPanel {events} onGoChat={() => selectTab('chat')} />
    </div>

    <div
      id="theia-tabpanel-goals"
      class="theia-tab-panel"
      role="tabpanel"
      aria-labelledby="theia-tab-goals"
      hidden={activeTab !== 'goals'}
    >
      <TheiaGoalsPanel {currentUser} onAskPlan={askTheiaToPlan} />
    </div>

    <div
      id="theia-tabpanel-apps"
      class="theia-tab-panel"
      role="tabpanel"
      aria-labelledby="theia-tab-apps"
      hidden={activeTab !== 'apps'}
    >
      <TheiaAppsPanel phase={status.phase} {credential} {autoLoadEnabled} />
    </div>
  </div>
</section>

<style>
  .theia-page {
    display: flex;
    flex-direction: column;
    gap: 10px;
    width: 100%;
    max-width: 600px;
    margin: 0 auto;
    height: calc(100dvh - var(--bottom-nav-h, 0px) - 2rem);
    max-height: calc(100dvh - var(--bottom-nav-h, 0px) - 2rem);
    min-height: 0;
    overflow: hidden;
    padding: 4px 2px 6px;
    box-sizing: border-box;
    color: var(--text-primary);
    font-family: var(--font-sans);
  }
  @media (max-width: 768px) {
    .theia-page {
      height: calc(100dvh - var(--bottom-nav-h, 0px) - 1rem);
      max-height: calc(100dvh - var(--bottom-nav-h, 0px) - 1rem);
    }
  }
  .theia-header {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 8px;
    padding: 2px;
  }
  .theia-round-btn {
    justify-self: start;
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    box-shadow: var(--shadow-xs);
    cursor: pointer;
  }
  .theia-round-btn:hover {
    background: var(--bg-hover);
  }
  .theia-round-btn:focus-visible,
  .theia-pill-action:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-agent-head {
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-width: 0;
  }
  .theia-avatar {
    position: relative;
    display: grid;
    place-items: center;
    width: 50px;
    height: 50px;
    overflow: hidden;
    border: 0;
    border-radius: 15px;
    background: var(--bg-tertiary);
    padding: 0;
    line-height: 0;
    cursor: pointer;
    flex: none;
  }
  .theia-avatar:hover {
    background: var(--bg-hover);
  }
  .theia-avatar:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-live-dot {
    position: absolute;
    right: -2px;
    bottom: -2px;
    width: 12px;
    height: 12px;
    box-sizing: border-box;
    border-radius: var(--radius-pill);
    border: 2px solid var(--bg-primary);
    background: var(--text-muted);
  }
  .theia-live-dot[data-tone='ready'] {
    background: var(--accent);
  }
  .theia-live-dot[data-tone='starting'] {
    background: var(--accent);
    animation: theia-pulse 1.4s ease-in-out infinite;
  }
  .theia-live-dot[data-tone='warn'] {
    background: var(--warning);
  }
  .theia-live-dot[data-tone='danger'] {
    background: var(--danger);
  }
  .theia-agent-name {
    margin: 0;
    font-family: var(--font-display);
    font-size: 0.92rem;
    font-weight: 600;
    line-height: 1.2;
    white-space: nowrap;
  }
  .theia-pill-action {
    justify-self: end;
    height: 38px;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 0 16px;
    font: inherit;
    font-size: 0.82rem;
    font-weight: 600;
    white-space: nowrap;
    box-shadow: var(--shadow-xs);
    cursor: pointer;
  }
  .theia-pill-action:hover {
    background: var(--bg-hover);
  }
  @keyframes theia-pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.4;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .theia-live-dot[data-tone='starting'] {
      animation: none;
    }
  }
  .theia-tabs {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    align-self: center;
    width: min(280px, 100%);
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    padding: 5px;
    box-sizing: border-box;
  }
  .theia-tab {
    flex: 1;
    display: grid;
    place-items: center;
    height: 40px;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    transition:
      background var(--duration-fast) var(--ease-standard),
      color var(--duration-fast) var(--ease-standard);
  }
  .theia-tab:hover {
    color: var(--text-primary);
  }
  .theia-tab.is-active {
    background: var(--bg-elevated);
    color: var(--text-primary);
    box-shadow: var(--shadow-xs);
  }
  .theia-tab:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-tab-icon {
    display: inline-flex;
    line-height: 0;
  }
  .theia-notice,
  .theia-notice-row {
    align-self: center;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 8px;
    max-width: 100%;
    margin: 0;
    border-radius: 18px;
    background: var(--bg-tertiary);
    padding: 8px 14px;
    color: var(--text-secondary);
    font-size: 0.82rem;
    line-height: 1.4;
    text-align: center;
  }
  .theia-notice-text {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .theia-link-pill {
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 4px 12px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    box-shadow: var(--shadow-xs);
    cursor: pointer;
  }
  .theia-link-pill:hover {
    background: var(--bg-hover);
  }
  .theia-tab-panels {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .theia-tab-panel {
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  .theia-tab-panel[hidden] {
    display: none;
  }
  .theia-tab-panel--chat {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .theia-tab-panel--chat[hidden] {
    display: none;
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
