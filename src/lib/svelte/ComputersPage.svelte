<script lang="ts">
import { onMount } from 'svelte';
import type { WindowEntry } from 'wland/client';
import { computersImageUrl, computersWispServers } from '../../lib/computers/config.ts';
import { ComputersRuntime, type ComputersStatus } from '../../lib/computers/runtime.ts';
import { snapshotWindows } from '../../lib/computers/taskbar.ts';
import { t } from '../../lib/i18n.ts';
import { iconHtml } from '../../lib/post/icon-html.ts';

interface ComputersUser {
  id: string;
  username: string;
}

let { currentUser }: { currentUser: ComputersUser } = $props();

let desktop: HTMLDivElement;
let terminalHost: HTMLDivElement;
let runtime: ComputersRuntime | null = null;
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let status = $state<ComputersStatus>({ phase: 'idle', message: '' });
let logs = $state<string[]>([]);
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let windows = $state<WindowEntry[]>([]);
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let showLog = $state(false);
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let showTerminal = $state(false);
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let showStart = $state(false);
let busy = $state(false);
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let actionError = $state('');
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let clock = $state('');

const imageUrl = computersImageUrl(import.meta.env.VITE_COMPUTERS_IMAGE_URL);
const wispServers = computersWispServers(import.meta.env.VITE_COMPUTERS_WISP_SERVERS);

onMount(() => {
  const tick = () => {
    clock = new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  };
  tick();
  const timer = setInterval(tick, 1000);
  const syncWindows = () => {
    windows = snapshotWindows(runtime?.wland);
  };
  runtime = new ComputersRuntime({
    accountId: currentUser.id,
    imageUrl,
    wispServers,
    desktop,
    onStatus: (next) => {
      status = next;
    },
    onLog: (line) => {
      logs = [...logs.slice(-199), line];
    },
    onWindowsChange: syncWindows,
  });
  void runtime.boot();
  return () => {
    clearInterval(timer);
    void runtime?.dispose();
  };
});

function icon(name: Parameters<typeof iconHtml>[0], size = 16): string {
  return iconHtml(name, size);
}

async function run(action: () => Promise<void>): Promise<void> {
  if (!runtime || busy) return;
  busy = true;
  actionError = '';
  try {
    await action();
  } catch (error) {
    actionError = error instanceof Error ? error.message : String(error);
  } finally {
    busy = false;
  }
}

async function openTerminal(): Promise<void> {
  if (!runtime) return;
  showStart = false;
  showTerminal = true;
  await run(async () => {
    await Promise.resolve();
    await runtime?.openTerminal(terminalHost);
  });
}

function openFirefox(): void {
  showStart = false;
  void run(async () => {
    await runtime?.openFirefox();
  });
}

function powerOff(): void {
  showStart = false;
  void run(async () => {
    await runtime?.shutdown();
  });
}

function reset(): void {
  showStart = false;
  if (!window.confirm(t('computers.reset_confirm'))) return;
  void run(async () => {
    await runtime?.reset();
  });
}

function retry(): void {
  if (!runtime) return;
  void run(async () => {
    const next = new ComputersRuntime({
      accountId: currentUser.id,
      imageUrl,
      wispServers,
      desktop,
      onStatus: (value) => {
        status = value;
      },
      onLog: (line) => {
        logs = [...logs.slice(-199), line];
      },
      onWindowsChange: () => {
        windows = snapshotWindows(runtime?.wland);
      },
    });
    const previous = runtime;
    runtime = next;
    await previous?.dispose();
    await next.boot();
  });
}

function activate(w: WindowEntry): void {
  if (w.minimized || !w.focused) w.restore();
  else w.minimize();
}
</script>

<div class="computers-page app">
  <header class="computers-topbar topbar" aria-label="menu bar">
    <span class="computers-topbar-name">{t('computers.title')}</span>
    <span class="computers-topbar-status">{status.message || t('computers.starting')}</span>
  </header>

  <div class="computers-stage computers-workspace workspace">
    <div class="computers-desktop desktop" bind:this={desktop}></div>

    {#if showTerminal}
      <section class="computers-window computers-terminal-window" aria-label={t('computers.terminal')}>
        <div class="computers-window-title">
          <span>{t('computers.terminal')}</span>
          <button type="button" class="computers-window-close" onclick={() => (showTerminal = false)}>
            {@html icon('close', 12)}
          </button>
        </div>
        <div class="computers-terminal" bind:this={terminalHost}></div>
      </section>
    {/if}

    {#if status.phase !== 'running'}
      <div class="computers-overlay" class:computers-overlay--error={status.phase === 'error'}>
        <div class="computers-overlay-card">
          <span
            class="computers-overlay-icon"
            class:computers-overlay-icon--spin={status.phase === 'booting' || status.phase === 'starting' || status.phase === 'checking'}
          >
            {@html icon(status.phase === 'error' ? 'warning' : status.phase === 'unsupported' ? 'lock' : 'monitor', 28)}
          </span>
          <h2 class="computers-overlay-title">
            {status.phase === 'unsupported' ? t('computers.unsupported_title') : t('computers.status_title')}
          </h2>
          <p class="computers-overlay-body">{status.message || t('computers.starting')}</p>
          {#if status.phase === 'error' || status.phase === 'unsupported' || status.phase === 'stopped'}
            <button type="button" class="computers-button computers-button--primary" onclick={retry} disabled={busy}>
              {@html icon('refresh', 15)}
              <span>{t('computers.retry')}</span>
            </button>
          {/if}
          {#if status.phase === 'unsupported'}
            <p class="computers-overlay-note">{t('computers.unsupported_body')}</p>
          {/if}
        </div>
      </div>
    {/if}

    {#if actionError}
      <p class="computers-error" role="alert">{actionError}</p>
    {/if}

    {#if showLog}
      <section class="computers-window computers-log" aria-label={t('computers.logs')}>
        <div class="computers-window-title">
          <span>{t('computers.logs')}</span>
          <button type="button" class="computers-window-close" onclick={() => (showLog = false)}>{@html icon('close', 12)}</button>
        </div>
        {#if logs.length === 0}
          <p class="computers-log-empty">{t('computers.no_logs')}</p>
        {:else}
          <ol class="computers-log-lines">
            {#each logs as line, index (index)}
              <li>{line}</li>
            {/each}
          </ol>
        {/if}
      </section>
    {/if}
  </div>

  <!-- Windows-style taskbar -->
  <footer class="computers-dock dock computers-taskbar" aria-label="Dock">
    <button type="button" class="taskbar-start" onclick={() => (showStart = !showStart)} disabled={status.phase !== 'running'}>
      {@html icon('monitor', 16)}
      <span>{t('computers.start')}</span>
    </button>

    <div class="taskbar-apps" data-window-count={windows.length}>
      {#each windows as w (w.key)}
        <button
          type="button"
          class="taskbar-app"
          class:active={w.focused && !w.minimized}
          class:minimized={w.minimized}
          title={w.title}
          onclick={() => activate(w)}
        >
          <span class="taskbar-app-title">{w.title}</span>
        </button>
      {/each}
      {#if showTerminal}
        <button type="button" class="taskbar-app active" onclick={() => (showTerminal = !showTerminal)}>
          <span class="taskbar-app-title">{t('computers.terminal')}</span>
        </button>
      {/if}
    </div>

    <div class="taskbar-tray">
      <button type="button" class="taskbar-icon" onclick={() => (showLog = !showLog)} title={t('computers.logs')}>{@html icon('terminal', 14)}</button>
      <button type="button" class="taskbar-icon" onclick={powerOff} disabled={busy || status.phase !== 'running'} title={t('computers.power_off')}>{@html icon('lock', 14)}</button>
      <span class="taskbar-clock">{clock}</span>
    </div>

    {#if showStart}
      <button type="button" class="start-backdrop" aria-label="Close" onclick={() => (showStart = false)}></button>
      <div class="start-menu" role="menu">
        <div class="start-menu-head">{@html icon('monitor', 18)}{t('computers.title')}</div>
        <button type="button" class="start-menu-item" role="menuitem" onclick={openFirefox} disabled={busy || status.phase !== 'running'}>
          {@html icon('explore', 16)}<span>Firefox</span>
        </button>
        <button type="button" class="start-menu-item" role="menuitem" onclick={openTerminal} disabled={status.phase !== 'running'}>
          {@html icon('terminal', 16)}<span>{t('computers.terminal')}</span>
        </button>
        <div class="start-menu-sep"></div>
        <button type="button" class="start-menu-item" role="menuitem" onclick={() => {
          showLog = true;
          showStart = false;
        }}>{@html icon('terminal', 16)}<span>{t('computers.logs')}</span></button>
        <button type="button" class="start-menu-item" role="menuitem" onclick={powerOff} disabled={busy || status.phase !== 'running'}>{@html icon('lock', 16)}<span>{t('computers.power_off')}</span></button>
        <button type="button" class="start-menu-item danger" role="menuitem" onclick={reset} disabled={busy || status.phase === 'checking' || status.phase === 'booting' || status.phase === 'starting'}>{@html icon('trash', 16)}<span>{t('computers.reset')}</span></button>
      </div>
    {/if}
  </footer>
</div>

<style>
  .computers-page {
    display: flex;
    flex-direction: column;
    min-width: 0;
    height: 100vh;
    min-height: 600px;
    background: #000;
  }

  .computers-stage {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: #0a0a0a;
  }

  .computers-desktop {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }

  /* my own shell windows (terminal/log), styled like the app windows */
  .computers-window {
    position: absolute;
    z-index: 5;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 10px;
    background: #111827;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
    color: #e5e7eb;
  }

  .computers-terminal-window {
    top: 40px;
    left: 32px;
    width: min(560px, 55%);
    height: 300px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .computers-window-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 8px 5px 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
    font-size: 0.78rem;
    color: #cbd5e1;
  }

  .computers-window-close {
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
    padding: 2px;
    border-radius: 4px;
  }

  .computers-window-close:hover {
    background: rgba(255, 255, 255, 0.1);
  }

  .computers-terminal {
    flex: 1;
    min-height: 0;
    padding: 6px;
  }

  .computers-log {
    top: 40px;
    right: 32px;
    width: min(420px, 45%);
    max-height: 260px;
    display: flex;
    flex-direction: column;
  }

  .computers-log-lines {
    margin: 0;
    padding: 8px 12px 8px 26px;
    overflow: auto;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.72rem;
    color: #94a3b8;
  }

  .computers-log-lines li {
    margin: 2px 0;
    overflow-wrap: anywhere;
  }

  .computers-log-empty {
    margin: 0;
    padding: 10px 12px;
    color: #64748b;
    font-size: 0.78rem;
  }

  /* macOS-style dock + topbar; keep .computers-taskbar as alias */
  .computers-taskbar,
  .computers-dock {
    position: relative;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 44px;
    padding: 4px 8px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(9, 12, 24, 0.92);
    backdrop-filter: blur(12px);
    color: #e5e7eb;
    font-size: 0.8rem;
  }

  .taskbar-start {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 12px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.06);
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .taskbar-start:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.12);
  }

  .taskbar-apps {
    display: flex;
    flex: 1;
    flex-wrap: nowrap;
    align-items: center;
    gap: 4px;
    min-width: 0;
    overflow: hidden;
    justify-content: center;
  }

  .taskbar-app {
    max-width: 180px;
    height: 34px;
    padding: 0 12px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    color: #cbd5e1;
    font: inherit;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .taskbar-app:hover {
    background: rgba(255, 255, 255, 0.08);
  }

  .taskbar-app.active {
    border-color: rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.1);
    color: #fff;
  }

  .taskbar-app.minimized {
    opacity: 0.55;
  }

  .taskbar-tray {
    display: flex;
    align-items: center;
    gap: 8px;
    padding-left: 8px;
    border-left: 1px solid rgba(255, 255, 255, 0.08);
  }

  .taskbar-icon {
    border: 0;
    background: transparent;
    color: #cbd5e1;
    cursor: pointer;
    padding: 4px;
    border-radius: 6px;
  }

  .taskbar-icon:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
  }

  .taskbar-clock {
    font-variant-numeric: tabular-nums;
    color: #cbd5e1;
    padding: 0 4px;
  }

  .start-backdrop {
    position: fixed;
    inset: 0;
    z-index: 25;
    border: 0;
    background: transparent;
    cursor: default;
  }

  .start-menu {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 8px;
    width: 240px;
    padding: 8px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 12px;
    background: rgba(9, 12, 24, 0.97);
    backdrop-filter: blur(14px);
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
    z-index: 30;
  }

  .start-menu-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px 10px;
    font-weight: 600;
    color: #fff;
  }

  .start-menu-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: #e5e7eb;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .start-menu-item:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
  }

  .start-menu-item.danger {
    color: #f87171;
  }

  .start-menu-sep {
    height: 1px;
    margin: 6px 4px;
    background: rgba(255, 255, 255, 0.08);
  }

  /* unknown-web-style top bar + macOS-style dock */
  .computers-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    height: 30px;
    padding: 0 10px;
    font-size: 0.78rem;
    color: #ededed;
    background: rgba(8, 8, 8, 0.92);
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }

  .computers-topbar-name {
    font-weight: 600;
  }

  .computers-topbar-status {
    color: #a1a1a1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* status overlay + my own window-style elements */
  .computers-overlay {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 20px;
    background: rgba(9, 12, 24, 0.72);
    color: #e5e7eb;
    backdrop-filter: blur(2px);
    z-index: 10;
  }

  .computers-overlay--error {
    background: rgba(40, 8, 8, 0.78);
  }

  .computers-overlay-card {
    max-width: 560px;
    text-align: center;
  }

  .computers-overlay-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 52px;
    height: 52px;
    margin-bottom: 10px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.08);
  }

  .computers-overlay-icon--spin {
    animation: computers-pulse 1.4s ease-in-out infinite;
  }

  .computers-overlay-title {
    margin: 0 0 6px;
    font-size: 1.05rem;
  }

  .computers-overlay-body {
    margin: 0 0 14px;
    color: #cbd5e1;
    font-size: 0.88rem;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  .computers-overlay-note {
    margin: 14px 0 0;
    color: #94a3b8;
    font-size: 0.78rem;
    line-height: 1.5;
  }

  .computers-button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 10px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.06);
    color: inherit;
    font: inherit;
    font-size: 0.8rem;
    cursor: pointer;
  }

  .computers-button--primary {
    border-color: transparent;
    background: #e5e7eb;
    color: #0b1020;
  }

  .computers-error {
    position: absolute;
    left: 12px;
    bottom: 12px;
    z-index: 10;
    margin: 0;
    max-width: min(520px, 90%);
    padding: 8px 10px;
    border-radius: 8px;
    background: rgba(220, 38, 38, 0.15);
    color: #fca5a5;
    font-size: 0.82rem;
    overflow-wrap: anywhere;
  }

  @keyframes computers-pulse {
    0%,
    100% {
      opacity: 0.55;
    }
    50% {
      opacity: 1;
    }
  }
</style>
