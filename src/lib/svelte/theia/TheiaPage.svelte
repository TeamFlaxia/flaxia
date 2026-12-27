<script lang="ts">
// Theia workspace page: chat-only agent screen. The Alpine workspace boots
// automatically (unless disabled in Settings > Theia) and the agent panel
// drives the session.
import { onMount } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { navigate } from '../../navigation.ts';
import { getTheiaAutoLoadEnabled, THEIA_AUTO_LOAD_EVENT } from '../../theia/prefs.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';
import type { TheiaStatus } from '../../theia/runtime-types.ts';
import TheiaAgentPanel from './TheiaAgentPanel.svelte';

let { currentUser }: { currentUser: { id: string; username: string } } = $props();

let status = $state<TheiaStatus>({ phase: 'idle', message: '' });
let notice = $state<string | null>(null);
let runtime = $state.raw<TheiaRuntime | null>(null);
let autoLoadEnabled = $state(getTheiaAutoLoadEnabled());

const running = $derived(status.phase === 'running');
const statusMessage = $derived(
  status.message ||
    (status.phase === 'idle' && autoLoadEnabled
      ? $translate('theia.workspace_starting')
      : $translate('theia.status_idle')),
);

function openSettings(): void {
  void navigate('/settings?category=theia');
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
    <div class="theia-heading">
      <h1>{$translate('theia.title')}</h1>
      <p class="theia-subtitle">{$translate('theia.subtitle')}</p>
    </div>
  </header>

  {#if !running}
    <div class="theia-status" role="status" aria-live="polite">
      <span class="theia-phase" data-phase={status.phase}>{status.phase}</span>
      <span class="theia-status-message">{statusMessage}</span>
      {#if typeof status.progress === 'number'}
        <span class="theia-progress">{Math.round(status.progress * 100)}%</span>
      {/if}
      {#if status.phase === 'unsupported' || status.phase === 'error'}
        <button class="theia-link-button" type="button" onclick={openSettings}>
          {$translate('theia.open_settings')}
        </button>
      {/if}
    </div>
  {/if}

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

  <TheiaAgentPanel {runtime} phase={status.phase} />
</section>

<style>
  .theia-page {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 16px;
    color: var(--text-primary);
    font-family: var(--font-sans);
  }
  .theia-header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .theia-heading h1 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.5rem;
  }
  .theia-subtitle {
    margin: 4px 0 0;
    color: var(--text-secondary);
  }
  .theia-status {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    padding: 10px 12px;
  }
  .theia-phase {
    border-radius: var(--radius-pill);
    background: var(--accent-soft);
    color: var(--accent-text);
    padding: 2px 10px;
    font-size: 0.8rem;
    font-weight: 600;
    text-transform: uppercase;
  }
  .theia-status-message {
    color: var(--text-secondary);
  }
  .theia-progress {
    margin-left: auto;
    font-variant-numeric: tabular-nums;
  }
  .theia-notice {
    margin: 0;
    border: 1px solid var(--warning);
    border-radius: var(--radius-md);
    background: var(--bg-tertiary);
    padding: 10px 12px;
    color: var(--text-secondary);
  }
  .theia-hint-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    padding: 10px 12px;
  }
  .theia-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.9rem;
  }
  .theia-link-button {
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 6px 10px;
    font: inherit;
    font-size: 0.85rem;
    cursor: pointer;
  }
  .theia-link-button:hover {
    background: var(--bg-hover);
  }
</style>
