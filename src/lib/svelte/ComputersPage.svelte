<script lang="ts">
import { onMount } from 'svelte';
import { computersImageUrl, computersWispServers } from '../../lib/computers/config.ts';
import { startDisplaySurface } from '../../lib/computers/display.ts';
import { ComputersRuntime, type ComputersStatus } from '../../lib/computers/runtime.ts';
import { snapshotWindows } from '../../lib/computers/taskbar.ts';
import { xpWindow } from '../../lib/computers/xp-window-action.ts';
import {
  initialXpWindowState,
  type Rect,
  toggleMaximized,
  withWindowRect,
  type XpWindowState,
} from '../../lib/computers/xp-window-layout.ts';
import '../computers/xp.css';
import type { WindowEntry } from 'wland/client';
import { t } from '../../lib/i18n.ts';
import { iconHtml } from '../../lib/post/icon-html.ts';
import ComputersBootScreen from './ComputersBootScreen.svelte';

interface ComputersUser {
  id: string;
  username: string;
}

let { currentUser }: { currentUser: ComputersUser } = $props();

let desktop: HTMLDivElement;
let terminalHost: HTMLDivElement;
let stage = $state<HTMLDivElement>();
let logBody = $state<HTMLDivElement>();
let runtime = $state<ComputersRuntime | null>(null);
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let status = $state<ComputersStatus>({ phase: 'idle', message: '' });
let logs = $state<string[]>([]);
let windows = $state<WindowEntry[]>([]);
let showLog = $state(false);
let showTerminal = $state(false);
let showDisplay = $state(false);
let displayMode = $state<{ width: number; height: number } | null>(null);
let displayCanvas = $state<HTMLCanvasElement | undefined>(undefined);
let soundState = $state<string | undefined>(undefined);
let soundPlaying = $state(false);
let minecraftBusy = $state(false);
let showStart = $state(false);
let busy = $state(false);
// Floating XP windows: the action clamps them to the stage, these hold the
// current geometry so maximize/restore and the taskbar agree with the drag.
let terminalWindow = $state<XpWindowState>(initialXpWindowState({ left: 28, top: 36, width: 620, height: 320 }));
let displayWindow = $state<XpWindowState>(initialXpWindowState({ left: 120, top: 80, width: 720, height: 480 }));
let logWindow = $state<XpWindowState>(initialXpWindowState({ left: 700, top: 36, width: 420, height: 280 }));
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
    onDisplayChange: (mode) => {
      displayMode = mode;
      if (mode) showDisplay = true;
    },
    onAudioChange: () => {
      soundState = runtime?.audioState;
      soundPlaying = runtime?.audioPlaying ?? false;
    },
  });
  void runtime.boot();
  return () => {
    clearInterval(timer);
    void runtime?.dispose();
  };
});

$effect(() => {
  if (!showDisplay || !displayCanvas || !runtime) return;
  const surface = startDisplaySurface(displayCanvas, runtime);
  return () => surface.dispose();
});

// Follow new log lines while the Logs window is open.
$effect(() => {
  const last = logs.at(-1);
  if (!showLog || !logBody || last === undefined) return;
  logBody.scrollTop = logBody.scrollHeight;
});

function stageSize(): { width: number; height: number } {
  return { width: stage?.clientWidth ?? 0, height: stage?.clientHeight ?? 0 };
}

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

async function openMinecraft(): Promise<void> {
  showStart = false;
  showDisplay = true;
  // The first run installs X, Java, pipx and the launcher: show the log so the
  // package output and the Mojang download are visible instead of a still box.
  showLog = true;
  minecraftBusy = true;
  try {
    await run(async () => {
      await runtime?.openMinecraft();
    });
  } finally {
    minecraftBusy = false;
  }
}

async function openOpenCode(): Promise<void> {
  if (!runtime) return;
  showStart = false;
  showTerminal = true;
  await run(async () => {
    await Promise.resolve();
    await runtime?.openOpenCode(terminalHost);
  });
}

function enableSound(): void {
  runtime?.startAudio();
  soundState = runtime?.audioState;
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
      onDisplayChange: (mode) => {
        displayMode = mode;
        if (mode) showDisplay = true;
      },
      onAudioChange: () => {
        soundState = runtime?.audioState;
        soundPlaying = runtime?.audioPlaying ?? false;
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

<div class="computers-page xp-desktop">
  <div class="computers-stage" bind:this={stage}>
    <div class="computers-desktop" bind:this={desktop}></div>
    <!-- wland owns its container's children: keep our own UI next to it -->
    <div class="xp-desktop-icons">
      <button type="button" class="xp-icon" onclick={openTerminal} disabled={status.phase !== 'running'}>
        <span>{@html icon('terminal', 32)}</span>
        <span>{t('computers.terminal')}</span>
      </button>
      <button type="button" class="xp-icon" onclick={openFirefox} disabled={status.phase !== 'running'}>
        <span>{@html icon('explore', 32)}</span>
        <span>Firefox</span>
      </button>
      <button type="button" class="xp-icon" onclick={openMinecraft} disabled={status.phase !== 'running' || minecraftBusy}>
        <span>{@html icon('game', 32)}</span>
        <span>{t('computers.minecraft')}</span>
      </button>
      <button type="button" class="xp-icon" onclick={openOpenCode} disabled={status.phase !== 'running'}>
        <span>{@html icon('terminal', 32)}</span>
        <span>{t('computers.opencode')}</span>
      </button>
      <button type="button" class="xp-icon" onclick={reset} disabled={busy}>
        <span>{@html icon('trash', 32)}</span>
        <span>{t('computers.reset')}</span>
      </button>
    </div>

    {#if status.phase !== 'running' && status.phase !== 'error' && status.phase !== 'unsupported' && status.phase !== 'stopped'}
      <ComputersBootScreen {status} />
    {/if}

    {#if status.phase === 'error' || status.phase === 'unsupported' || status.phase === 'stopped'}
      <section class="window xp-boot" role="status">
        <div class="title-bar">
          <div class="title-bar-text">{t('computers.title')}</div>
          <div class="title-bar-controls">
            <button aria-label="Minimize" disabled></button>
            <button aria-label="Maximize" disabled></button>
            <button aria-label="Close" disabled></button>
          </div>
        </div>
        <div class="window-body xp-boot-body">
          <span class="xp-boot-icon">{@html icon(status.phase === 'error' ? 'warning' : 'monitor', 32)}</span>
          <div>
            <strong>{status.phase === 'unsupported' ? t('computers.unsupported_title') : t('computers.status_title')}</strong>
            <p>{status.message || t('computers.starting')}</p>
            {#if status.phase === 'unsupported'}
              <p class="xp-note">{t('computers.unsupported_body')}</p>
            {/if}
            <button type="button" onclick={retry} disabled={busy}>{t('computers.retry')}</button>
          </div>
        </div>
        <div class="status-bar xp-status-bar">
          <p>{t('computers.title')}</p>
        </div>
      </section>
    {/if}

    {#if showTerminal}
      <section
        class="window xp-window xp-terminal-window"
        aria-label={t('computers.terminal')}
        use:xpWindow={{
          rect: terminalWindow.rect,
          min: { width: 320, height: 200 },
          onRectChange: (rect) => (terminalWindow = withWindowRect(terminalWindow, rect)),
        }}
      >
        <div class="title-bar">
          <div class="title-bar-text">{t('computers.terminal')}</div>
          <div class="title-bar-controls">
            <button aria-label="Minimize" onclick={() => (showTerminal = false)}></button>
            <button aria-label="Maximize" onclick={() => (terminalWindow = toggleMaximized(terminalWindow, stageSize()))}></button>
            <button aria-label="Close" onclick={() => (showTerminal = false)}></button>
          </div>
        </div>
        <div class="window-body xp-terminal-body">
          <div class="computers-terminal" bind:this={terminalHost}></div>
        </div>
        <div class="status-bar xp-status-bar"><p>Debian 13 · kwtty</p></div>
        <span class="xp-resize-handle" aria-hidden="true"></span>
      </section>
    {/if}

    {#if showDisplay}
      <section
        class="window xp-window xp-display-window"
        aria-label={t('computers.display')}
        use:xpWindow={{
          rect: displayWindow.rect,
          min: { width: 320, height: 240 },
          onRectChange: (rect) => (displayWindow = withWindowRect(displayWindow, rect)),
        }}
      >
        <div class="title-bar">
          <div class="title-bar-text">{t('computers.display')} · Debian 13</div>
          <div class="title-bar-controls">
            <button aria-label="Minimize" onclick={() => (showDisplay = false)}></button>
            <button aria-label="Maximize" onclick={() => (displayWindow = toggleMaximized(displayWindow, stageSize()))}></button>
            <button aria-label="Close" onclick={() => (showDisplay = false)}></button>
          </div>
        </div>
        <div class="window-body xp-display-body">
          {#if displayMode}
            <canvas bind:this={displayCanvas} class="computers-display-canvas" width={displayMode.width} height={displayMode.height}></canvas>
          {:else}
            <p class="xp-note">{t('computers.display_waiting')}</p>
          {/if}
        </div>
        <div class="status-bar xp-status-bar"><p>Minecraft {t('computers.minecraft_version')} · X11</p></div>
        <span class="xp-resize-handle" aria-hidden="true"></span>
      </section>
    {/if}

    {#if showLog}
      <section
        class="window xp-window xp-log-window"
        aria-label={t('computers.logs')}
        use:xpWindow={{
          rect: logWindow.rect,
          min: { width: 260, height: 160 },
          onRectChange: (rect) => (logWindow = withWindowRect(logWindow, rect)),
        }}
      >
        <div class="title-bar">
          <div class="title-bar-text">{t('computers.logs')}</div>
          <div class="title-bar-controls">
            <button aria-label="Minimize" onclick={() => (showLog = false)}></button>
            <button aria-label="Maximize" onclick={() => (logWindow = toggleMaximized(logWindow, stageSize()))}></button>
            <button aria-label="Close" onclick={() => (showLog = false)}></button>
          </div>
        </div>
        <div class="window-body xp-log-body" bind:this={logBody}>
          {#if logs.length === 0}
            <p>{t('computers.no_logs')}</p>
          {:else}
            <ol class="computers-log-lines">
              {#each logs as line, index (index)}
                <li>{line}</li>
              {/each}
            </ol>
          {/if}
        </div>
        <div class="status-bar xp-status-bar"><p>{logs.length} lines</p></div>
        <span class="xp-resize-handle" aria-hidden="true"></span>
      </section>
    {/if}

    {#if actionError}
      <p class="xp-error" role="alert">{actionError}</p>
    {/if}
  </div>

  <!-- Windows XP-style taskbar -->
  <footer class="computers-taskbar xp-taskbar">
    <button type="button" class="taskbar-start xp-start" onclick={() => (showStart = !showStart)} disabled={status.phase !== 'running'}>
      <span class="xp-start-flag">{@html icon('monitor', 17)}</span>
      <span>start</span>
    </button>

    <div class="taskbar-apps xp-task-buttons" data-window-count={windows.length}>
      {#each windows as w (w.key)}
        <button type="button" class="taskbar-app xp-task-button" class:active={w.focused && !w.minimized} title={w.title} onclick={() => activate(w)}>
          <span class="taskbar-app-title">{w.title}</span>
        </button>
      {/each}
      {#if showTerminal}
        <button type="button" class="taskbar-app xp-task-button active" onclick={() => (showTerminal = !showTerminal)}>
          <span class="taskbar-app-title">{t('computers.terminal')}</span>
        </button>
      {/if}
      {#if showDisplay}
        <button type="button" class="taskbar-app xp-task-button active" onclick={() => (showDisplay = !showDisplay)}>
          <span class="taskbar-app-title">{t('computers.display')}</span>
        </button>
      {/if}
    </div>

    <div class="taskbar-tray xp-tray">
      <button type="button" class="xp-tray-button" onclick={() => (showLog = !showLog)} title={t('computers.logs')}>{@html icon('terminal', 13)}</button>
      <button
        type="button"
        class="xp-tray-button"
        onclick={enableSound}
        disabled={soundState !== 'waiting' || soundPlaying}
        aria-pressed={soundPlaying}
        title={t('computers.enable_sound')}
      >{@html icon('audio', 13)}</button>
      <button type="button" class="xp-tray-button" onclick={powerOff} disabled={busy || status.phase !== 'running'} title={t('computers.power_off')}>{@html icon('lock', 13)}</button>
      <span class="taskbar-clock xp-clock">{clock}</span>
    </div>

    {#if showStart}
      <button type="button" class="start-backdrop" aria-label="Close" onclick={() => (showStart = false)}></button>
      <div class="xp-start-menu window" role="menu">
        <div class="xp-start-head"><span>{currentUser.username}</span></div>
        <div class="xp-start-columns">
          <div class="xp-start-left">
            <button type="button" class="start-menu-item" role="menuitem" onclick={openFirefox} disabled={busy || status.phase !== 'running'}>
              {@html icon('explore', 20)}<span>Firefox</span>
            </button>
            <button type="button" class="start-menu-item" role="menuitem" onclick={openTerminal} disabled={status.phase !== 'running'}>
              {@html icon('terminal', 20)}<span>{t('computers.terminal')}</span>
            </button>
            <button
              type="button"
              class="start-menu-item"
              role="menuitem"
              onclick={openMinecraft}
              disabled={busy || minecraftBusy || status.phase !== 'running'}
            >{@html icon('game', 20)}<span>{t('computers.minecraft')}</span></button>
            <button
              type="button"
              class="start-menu-item"
              role="menuitem"
              onclick={openOpenCode}
              disabled={busy || status.phase !== 'running'}
            >{@html icon('terminal', 20)}<span>{t('computers.opencode')}</span></button>
            <button
              type="button"
              class="start-menu-item"
              role="menuitem"
              onclick={() => {
                showDisplay = true;
                showStart = false;
              }}
              disabled={status.phase !== 'running'}
            >{@html icon('monitor', 20)}<span>{t('computers.display')}</span></button>
            <button
              type="button"
              class="start-menu-item"
              role="menuitem"
              onclick={() => {
                showLog = true;
                showStart = false;
              }}
            >{@html icon('terminal', 20)}<span>{t('computers.logs')}</span></button>
            <div class="xp-start-sep"></div>
            <button type="button" class="start-menu-item" role="menuitem" onclick={powerOff} disabled={busy || status.phase !== 'running'}>{@html icon('lock', 20)}<span>{t('computers.power_off')}</span></button>
            <button
              type="button"
              class="start-menu-item xp-danger"
              role="menuitem"
              onclick={reset}
              disabled={busy || status.phase === 'checking' || status.phase === 'booting' || status.phase === 'starting'}
            >{@html icon('trash', 20)}<span>{t('computers.reset')}</span></button>
          </div>
          <div class="xp-start-right">
            <strong>Flaxia Computers</strong>
            <p>{t('computers.hint')}</p>
          </div>
        </div>
        <div class="xp-start-footer">
          <button type="button" onclick={powerOff} disabled={busy || status.phase !== 'running'}>{@html icon('lock', 15)} {t('computers.power_off')}</button>
        </div>
      </div>
    {/if}
  </footer>
</div>

<style>
  .computers-page.xp-desktop {
    display: flex;
    flex-direction: column;
    height: 100vh;
    min-height: 600px;
    min-width: 0;
    overflow: hidden;
    color: #000;
    font-family: "Pixelated MS Sans Serif", Tahoma, sans-serif;
  }

  .computers-stage {
    position: relative;
    flex: 1;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    /* Keep window z-indexes below the taskbar/start menu. */
    isolation: isolate;
  }

  .computers-desktop {
    position: absolute;
    inset: 0;
    overflow: hidden;
    /* original CSS-only sky/hill, not a copyrighted wallpaper asset */
    background:
      radial-gradient(90% 60% at 78% 18%, #bfe3ff 0%, transparent 60%),
      linear-gradient(180deg, #2369b3 0%, #5aa5dc 52%, #77bd5b 52.5%, #2f7434 100%);
  }

  .xp-desktop-icons {
    z-index: 1;
    position: absolute;
    top: 12px;
    left: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-height: calc(100% - 24px);
    overflow-y: auto;
  }

  .xp-icon {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    width: 84px;
    padding: 4px;
    border: 1px solid transparent;
    background: transparent;
    color: #fff;
    font: inherit;
    font-size: 11px;
    text-shadow: 1px 1px 2px #000;
    cursor: pointer;
  }

  .xp-icon:hover:not(:disabled) {
    border-color: rgba(255, 255, 255, 0.5);
    background: rgba(20, 60, 130, 0.35);
  }

  .xp-icon > span:first-child {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    color: #fff;
  }

  .xp-window,
  .xp-boot {
    position: absolute;
    z-index: 5;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    max-width: 100%;
    max-height: 100%;
    background: #ece9d8;
    padding: 3px;
    box-shadow: 2px 3px 12px rgba(0, 0, 0, 0.35);
  }

  .xp-window > .title-bar {
    flex: 0 0 auto;
    cursor: grab;
    user-select: none;
    touch-action: none;
  }

  .xp-resize-handle {
    position: absolute;
    right: 0;
    bottom: 0;
    z-index: 2;
    width: 16px;
    height: 16px;
    cursor: nwse-resize;
    touch-action: none;
    background: linear-gradient(
      135deg,
      transparent 0 55%,
      #8b8b8b 55% 62%,
      transparent 62% 70%,
      #8b8b8b 70% 77%,
      transparent 77%
    );
  }

  .xp-boot {
    top: 50%;
    left: 50%;
    width: min(420px, 90%);
    transform: translate(-50%, -50%);
  }

  .xp-boot-body {
    display: flex;
    align-items: center;
    gap: 14px;
    min-height: 96px;
  }

  .xp-boot-icon {
    display: inline-flex;
    color: #2166b0;
  }

  .xp-boot-body p {
    margin: 6px 0 0;
    font-size: 12px;
  }

  .xp-note {
    color: #555;
  }

  .xp-terminal-body,
  .xp-log-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 6px;
  }

  /* xp.css hides the display overflow; the window may be smaller than the
     framebuffer, so let the body scroll instead. */
  .xp-window .xp-display-body {
    overflow: auto;
  }

  .xp-terminal-body .computers-terminal {
    height: 100%;
    min-height: 0;
    padding: 0;
    background: #000;
  }

  .computers-log-lines {
    margin: 0;
    padding-left: 18px;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 11px;
  }

  .xp-status-bar {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 6px;
    padding: 2px 4px;
    font-size: 11px;
  }

  .xp-status-bar p {
    margin: 0;
  }

  .xp-error {
    position: absolute;
    left: 10px;
    bottom: 10px;
    z-index: 10;
    margin: 0;
    max-width: min(520px, 90%);
    padding: 6px 8px;
    background: #fff0f0;
    border: 1px solid #c00;
    font-size: 12px;
  }

  .computers-taskbar.xp-taskbar {
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 34px;
    flex: 0 0 34px;
    padding: 2px 4px;
    background: linear-gradient(180deg, #245edb 0%, #3f8cf3 12%, #245edb 100%);
    color: #fff;
    font-size: 11px;
  }

  .taskbar-start.xp-start {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 10px 0 6px;
    border: 1px solid #1c4a9c;
    border-radius: 0 10px 10px 0;
    background: linear-gradient(180deg, #63b34b 0%, #3c9228 90%);
    color: #fff;
    font: inherit;
    font-size: 13px;
    font-weight: 700;
    font-style: italic;
    text-shadow: 1px 1px 1px #15460c;
    cursor: pointer;
  }

  .xp-start-flag {
    display: inline-flex;
  }

  .taskbar-apps.xp-task-buttons {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 3px;
    min-width: 0;
    overflow: hidden;
  }

  .taskbar-app.xp-task-button {
    display: inline-flex;
    align-items: center;
    min-width: 40px;
    max-width: 180px;
    height: 26px;
    padding: 0 8px;
    border: 1px solid #173b7a;
    background: #3d81e8;
    color: #fff;
    font: inherit;
    font-size: 11px;
    text-align: left;
    cursor: pointer;
  }

  .taskbar-app.xp-task-button.active {
    background: #1751b7;
    border-style: inset;
  }

  .taskbar-app-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .taskbar-tray.xp-tray {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 8px;
    border-left: 1px solid rgba(255, 255, 255, 0.35);
    background: linear-gradient(180deg, #25a3e8 0%, #1595dc 100%);
  }

  .xp-tray-button {
    border: 0;
    background: transparent;
    color: #fff;
    cursor: pointer;
    padding: 2px;
  }

  .taskbar-clock.xp-clock {
    min-width: 48px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .start-backdrop {
    position: fixed;
    inset: 0;
    z-index: 25;
    border: 0;
    background: transparent;
    cursor: default;
  }

  .xp-start-menu {
    position: absolute;
    left: 2px;
    bottom: calc(100% + 2px);
    z-index: 30;
    display: flex;
    flex-direction: column;
    width: min(380px, calc(100vw - 8px));
    max-height: calc(100vh - 48px);
    padding: 3px;
    background: #fff;
    box-shadow: 2px 3px 12px rgba(0, 0, 0, 0.4);
  }

  .xp-start-head {
    display: flex;
    align-items: center;
    height: 54px;
    padding: 0 14px;
    border-radius: 8px 8px 0 0;
    background: linear-gradient(180deg, #2c6fcb 0%, #1a478e 100%);
    color: #fff;
    font-size: 15px;
    font-weight: 700;
    text-shadow: 1px 1px 2px #000;
  }

  .xp-start-columns {
    display: flex;
    min-height: 180px;
    overflow: auto;
  }

  .xp-start-left {
    width: 58%;
    padding: 8px 6px;
    background: #fff;
  }

  .xp-start-right {
    flex: 1;
    padding: 12px;
    background: linear-gradient(160deg, #d8e8ff 0%, #2058ae 100%);
    color: #fff;
    font-size: 11px;
  }

  .xp-start-right strong {
    display: block;
    margin-bottom: 8px;
  }

  .start-menu-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 6px 8px;
    border: 0;
    background: transparent;
    color: #000;
    font: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }

  .start-menu-item:hover:not(:disabled) {
    background: #316ac5;
    color: #fff;
  }

  .start-menu-item.xp-danger {
    color: #b00;
  }

  .xp-start-sep {
    height: 1px;
    margin: 6px 4px;
    background: #b8b8b8;
  }

  .xp-start-footer {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    padding: 6px 10px;
    background: #1a478e;
  }

  .xp-start-footer button {
    font-size: 11px;
  }
</style>
