<script lang="ts">
// Theia workspace page: Fuse-inspired, chat-centered shell. The Alpine workspace
// boots automatically (unless disabled in Settings > Theia); the top pill tab
// bar switches between Chat, Activity, Goals and Apps while keeping every tab
// panel mounted so the chat session and live events survive switches.
import { onMount } from 'svelte';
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

function openSettings(): void {
  void navigate('/settings?category=theia');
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
  };
});
</script>

<section class="theia-page" aria-label={$translate('theia.title')}>
  <header class="theia-header">
    <div class="theia-agent-head">
      <div class="theia-avatar" aria-hidden="true">T</div>
      <div class="theia-agent-meta">
        <div class="theia-live-row">
          <h1 class="theia-agent-name">Theia</h1>
          <span class="theia-live-dot" data-tone={headerStatus.tone} aria-hidden="true"></span>
          <span class="theia-live-text">{$translate(headerStatus.key)}</span>
          {#if headerStatus.needsSettings}
            <button class="theia-header-link" type="button" onclick={openSettings}>
              {$translate('theia.open_settings')}
            </button>
          {/if}
        </div>
        <p class="theia-subtitle">{$translate('theia.subtitle')}</p>
      </div>
    </div>
  </header>

  {#if !running}
    <div class="theia-status" role="status" aria-live="polite">
      <span class="theia-phase" data-phase={status.phase}>{status.phase}</span>
      <span class="theia-status-message">{statusMessage}</span>
      {#if typeof status.progress === 'number'}
        <span class="theia-progress" aria-hidden="true">{Math.round(status.progress * 100)}%</span>
      {/if}
    </div>
  {/if}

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
        tabindex={activeTab === tab.id ? 0 : -1}
        onclick={() => selectTab(tab.id)}
        onkeydown={(event) => onTabKeydown(event, index)}
      >
        <span class="theia-tab-icon" aria-hidden="true">{@html iconMarkup(tab.icon, { width: '16', height: '16' })}</span>
        <span class="theia-tab-label">{$translate(tab.labelKey)}</span>
      </button>
    {/each}
  </div>

  {#if notice}
    <p class="theia-notice" role="note">{notice}</p>
  {/if}

  {#if !autoLoadEnabled}
    <div class="theia-hint-row" role="note">
      <p class="theia-hint">{$translate('theia.auto_load_disabled_hint')}</p>
      <button class="theia-link-button" type="button" onclick={openSettings}>
        {$translate('theia.open_settings')}
      </button>
    </div>
  {/if}

  <div class="theia-tab-panels">
    <div
      id="theia-tabpanel-chat"
      class="theia-tab-panel"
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
    gap: 14px;
    width: 100%;
    max-width: 900px;
    margin: 0 auto;
    padding: 16px;
    box-sizing: border-box;
    color: var(--text-primary);
    font-family: var(--font-sans);
  }
  .theia-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .theia-agent-head {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .theia-avatar {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 46px;
    height: 46px;
    border: 1px solid var(--border);
    border-radius: 16px 16px 16px 6px;
    background: var(--accent-soft);
    color: var(--accent-text);
    font-family: var(--font-display);
    font-size: 1.3rem;
    font-weight: 700;
    box-shadow: var(--shadow-xs);
  }
  .theia-agent-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .theia-live-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .theia-agent-name {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.2rem;
    font-weight: 700;
    line-height: 1.2;
  }
  .theia-live-dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: var(--radius-pill);
    background: var(--text-muted);
  }
  .theia-live-dot[data-tone='ready'] {
    background: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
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
  .theia-live-text {
    color: var(--text-secondary);
    font-size: 0.88rem;
  }
  .theia-header-link {
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--accent-text);
    padding: 3px 11px;
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
  }
  .theia-header-link:hover {
    background: var(--bg-hover);
  }
  .theia-subtitle {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.82rem;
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
  .theia-status {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    align-self: flex-start;
    max-width: 100%;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-secondary);
    padding: 5px 12px;
    color: var(--text-secondary);
    font-size: 0.8rem;
  }
  .theia-phase {
    border-radius: var(--radius-pill);
    background: var(--accent-soft);
    color: var(--accent-text);
    padding: 1px 9px;
    font-size: 0.7rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .theia-tabs {
    display: flex;
    align-items: center;
    gap: 4px;
    align-self: center;
    max-width: 100%;
    overflow-x: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    padding: 4px;
    box-shadow: var(--shadow-sm);
  }
  .theia-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 0;
    border-radius: var(--radius-pill);
    background: none;
    color: var(--text-secondary);
    padding: 8px 16px;
    font: inherit;
    font-size: 0.9rem;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background var(--duration-fast) var(--ease-standard),
      color var(--duration-fast) var(--ease-standard);
  }
  .theia-tab:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-tab.is-active {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-tab:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-tab-icon {
    display: inline-flex;
    line-height: 0;
  }
  .theia-notice {
    margin: 0;
    border: 1px solid var(--warning);
    border-radius: var(--radius-xl);
    background: var(--bg-secondary);
    padding: 10px 12px;
    color: var(--text-secondary);
    font-size: 0.86rem;
  }
  .theia-hint-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-xl);
    background: var(--bg-secondary);
    padding: 10px 12px;
  }
  .theia-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.85rem;
  }
  .theia-link-button {
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 5px 12px;
    font: inherit;
    font-size: 0.82rem;
    cursor: pointer;
  }
  .theia-link-button:hover {
    background: var(--bg-hover);
  }
  .theia-tab-panel {
    min-width: 0;
  }
  .theia-tab-panel[hidden] {
    display: none;
  }
</style>
