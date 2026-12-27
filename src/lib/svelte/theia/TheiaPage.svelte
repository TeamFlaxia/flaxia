<script lang="ts">
// Theia workspace shell: boot Alpine, terminal, display, plugins, logs.
import { onMount, tick } from 'svelte';
import type { DisplayMode } from 'unkernel/web';
import { translate } from '../../i18n-svelte.ts';
import { THEIA_BUILTIN_PLUGINS } from '../../theia/plugins.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';
import type { TheiaStatus } from '../../theia/runtime-types.ts';
import TheiaAgentPanel from './TheiaAgentPanel.svelte';
import TheiaDevConsole from './TheiaDevConsole.svelte';
import TheiaDisplay from './TheiaDisplay.svelte';
import TheiaPluginsPanel from './TheiaPluginsPanel.svelte';

let { currentUser }: { currentUser: { id: string; username: string } } = $props();

const MAX_LOG_LINES = 300;
let status = $state<TheiaStatus>({ phase: 'idle', message: '' });
let logs = $state<string[]>([]);
let notice = $state<string | null>(null);
let displayMode = $state<DisplayMode | null>(null);
let runtime = $state.raw<TheiaRuntime | null>(null);
let terminalHost = $state<HTMLDivElement | undefined>();
let ready = $state(false);
let confirmReset = $state(false);

const busy = $derived(
  status.phase === 'checking' ||
    status.phase === 'booting' ||
    status.phase === 'starting' ||
    status.phase === 'stopping',
);
const running = $derived(status.phase === 'running');
const canBoot = $derived(ready && !busy && !running && status.phase !== 'unsupported');
const canStop = $derived(ready && !busy && running);
const canReset = $derived(ready && !busy && (running || status.phase === 'stopped' || status.phase === 'error'));

function pushLog(line: string): void {
  logs = [...logs.slice(-(MAX_LOG_LINES - 1)), line];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

onMount(() => {
  let disposed = false;
  void (async () => {
    const [{ TheiaRuntime: Runtime }, { theiaImageUrl, theiaWispServers }] = await Promise.all([
      import('../../theia/runtime.ts'),
      import('../../theia/config.ts'),
    ]);
    if (disposed) return;
    runtime = new Runtime({
      accountId: currentUser.id,
      imageUrl: theiaImageUrl(),
      wispServers: theiaWispServers(),
      onStatus: (next) => {
        status = next;
      },
      onLog: pushLog,
      onNotice: (message) => {
        notice = message;
      },
      onDisplayChange: (mode) => {
        displayMode = mode;
      },
    });
    ready = true;
  })();
  return () => {
    disposed = true;
    const active = runtime;
    runtime = null;
    void active?.dispose();
  };
});

async function boot(): Promise<void> {
  const active = runtime;
  if (!active || busy || running) return;
  notice = null;
  await active.boot();
  if (active.status.phase !== 'running' || !active.kernel) return;
  await tick();
  if (!terminalHost) return;
  try {
    await active.openTerminal(terminalHost);
  } catch (error) {
    pushLog(errorMessage(error));
  }
}

async function shutdown(): Promise<void> {
  const active = runtime;
  if (!active) return;
  try {
    await active.shutdown();
  } catch (error) {
    pushLog(errorMessage(error));
  }
}

function requestReset(): void {
  if (canReset) confirmReset = true;
}

function cancelReset(): void {
  confirmReset = false;
}

async function confirmResetDisk(): Promise<void> {
  confirmReset = false;
  const active = runtime;
  if (!active) return;
  try {
    await active.reset();
  } catch (error) {
    pushLog(errorMessage(error));
  }
}
</script>

<section class="theia-page" aria-label={$translate('theia.title')}>
  <header class="theia-header">
    <div class="theia-heading">
      <h1>{$translate('theia.title')}</h1>
      <p class="theia-subtitle">{$translate('theia.subtitle')}</p>
    </div>
    <div class="theia-actions">
      <button class="theia-button theia-button-primary" type="button" onclick={boot} disabled={!canBoot}>
        {busy ? $translate('theia.booting') : $translate('theia.boot')}
      </button>
      <button class="theia-button" type="button" onclick={shutdown} disabled={!canStop}>
        {$translate('theia.shutdown')}
      </button>
      <button
        class="theia-button theia-button-danger"
        type="button"
        onclick={requestReset}
        disabled={!canReset || confirmReset}
      >
        {$translate('theia.reset')}
      </button>
    </div>
  </header>

  <div class="theia-status" role="status" aria-live="polite">
    <span class="theia-phase" data-phase={status.phase}>{status.phase}</span>
    <span class="theia-status-message">{status.message || $translate('theia.status_idle')}</span>
    {#if typeof status.progress === 'number'}
      <span class="theia-progress">{Math.round(status.progress * 100)}%</span>
    {/if}
  </div>
  {#if notice}
    <p class="theia-notice" role="note">{notice}</p>
  {/if}
  {#if confirmReset}
    <div class="theia-reset-confirm" role="alertdialog" aria-labelledby="theia-reset-confirm-title">
      <p id="theia-reset-confirm-title">{$translate('theia.reset_confirm')}</p>
      <div class="theia-actions">
        <button class="theia-button theia-button-danger" type="button" onclick={confirmResetDisk}>
          {$translate('theia.reset_confirm_button')}
        </button>
        <button class="theia-button" type="button" onclick={cancelReset}>
          {$translate('theia.cancel')}
        </button>
      </div>
    </div>
  {/if}

  <div class="theia-grid">
    <div class="theia-main">
      <TheiaAgentPanel {runtime} phase={status.phase} />

      <section class="theia-panel" aria-label={$translate('theia.terminal')}>
        <h2>{$translate('theia.terminal')}</h2>
        {#if running}
          <div class="theia-terminal-host" bind:this={terminalHost}></div>
        {:else}
          <p class="theia-hint">
            {status.phase === 'unsupported' ? $translate('theia.unsupported') : $translate('theia.not_running')}
          </p>
        {/if}
      </section>

      {#if runtime && displayMode}
        <section class="theia-panel" aria-label={$translate('theia.display')}>
          <h2>{$translate('theia.display')}</h2>
          <TheiaDisplay {runtime} />
        </section>
      {/if}

      <section class="theia-panel" aria-label={$translate('theia.log')}>
        <h2>{$translate('theia.log')}</h2>
        <div class="theia-logs" role="log" aria-live="off">
          {#if logs.length === 0}
            <p class="theia-hint">{$translate('theia.log_empty')}</p>
          {:else}
            {#each logs as line, index (index)}
              <div class="theia-log-line">{line}</div>
            {/each}
          {/if}
        </div>
      </section>
    </div>

    <aside class="theia-side">
      <TheiaPluginsPanel plugins={THEIA_BUILTIN_PLUGINS} />
      <TheiaDevConsole {runtime} phase={status.phase} />
    </aside>
  </div>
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
  .theia-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .theia-button {
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 8px 14px;
    font: inherit;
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
  .theia-reset-confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    border: 1px solid var(--danger);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    padding: 10px 12px;
    color: var(--text-primary);
  }
  .theia-reset-confirm p {
    margin: 0;
  }
  .theia-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(280px, 360px);
    gap: 16px;
    align-items: start;
  }
  @media (max-width: 900px) {
    .theia-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .theia-main,
  .theia-side {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }
  .theia-panel {
    border: 1px solid var(--border);
    border-radius: var(--radius-card);
    background: var(--bg-elevated);
    padding: 14px;
  }
  .theia-panel h2 {
    margin: 0 0 10px;
    font-size: 1rem;
    font-family: var(--font-display);
  }
  .theia-terminal-host {
    min-height: 260px;
    border-radius: var(--radius-sm);
    background: var(--stage-canvas);
    overflow: hidden;
  }
  .theia-logs {
    max-height: 220px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-primary);
    padding: 8px 10px;
    font-family: var(--font-mono);
    font-size: 0.85rem;
  }
  .theia-log-line {
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-secondary);
  }
  .theia-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.9rem;
  }
</style>
