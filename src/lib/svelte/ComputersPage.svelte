<script lang="ts">
import { onMount } from 'svelte';
import { computersImageUrl } from '../../lib/computers/config.ts';
import { ComputersRuntime, type ComputersStatus } from '../../lib/computers/runtime.ts';
import { t } from '../../lib/i18n.ts';
import { iconHtml } from '../../lib/post/icon-html.ts';

interface ComputersUser {
  id: string;
  username: string;
}

let { currentUser }: { currentUser: ComputersUser } = $props();

let canvas: HTMLCanvasElement;
let runtime: ComputersRuntime | null = null;
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let status = $state<ComputersStatus>({ phase: 'idle', message: '' });
let logs = $state<string[]>([]);
// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
let showLog = $state(false);
let busy = $state(false);

const imageUrl = computersImageUrl(import.meta.env.VITE_COMPUTERS_IMAGE_URL);

onMount(() => {
  runtime = new ComputersRuntime({
    accountId: currentUser.id,
    imageUrl,
    canvas,
    onStatus: (next) => {
      status = next;
    },
    onLog: (line) => {
      logs = [...logs.slice(-99), line];
    },
  });
  void runtime.boot();
  return () => {
    void runtime?.dispose();
  };
});

// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
function icon(name: Parameters<typeof iconHtml>[0], size = 16): string {
  return iconHtml(name, size);
}

// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
async function powerOff(): Promise<void> {
  if (!runtime || busy) return;
  busy = true;
  try {
    await runtime.shutdown();
  } finally {
    busy = false;
  }
}

// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
async function reset(): Promise<void> {
  if (!runtime || busy) return;
  if (!window.confirm(t('computers.reset_confirm'))) return;
  busy = true;
  try {
    await runtime.reset();
  } finally {
    busy = false;
  }
}

// biome-ignore lint/correctness/noUnusedVariables: used in the Svelte markup
async function retry(): Promise<void> {
  if (!runtime || busy) return;
  busy = true;
  try {
    const next = new ComputersRuntime({
      accountId: currentUser.id,
      imageUrl,
      canvas,
      onStatus: (value) => {
        status = value;
      },
      onLog: (line) => {
        logs = [...logs.slice(-99), line];
      },
    });
    const previous = runtime;
    runtime = next;
    // The old PC's worker must stop and let go of the disk lock before the
    // new boot can acquire it.
    await previous.dispose();
    await next.boot();
  } finally {
    busy = false;
  }
}
</script>

<div class="computers-page">
  <header class="computers-header">
    <div class="computers-heading">
      <span class="computers-mark">{@html icon('monitor', 20)}</span>
      <div>
        <h1 class="computers-title fx-display">{t('computers.title')}</h1>
        <p class="computers-subtitle">{t('computers.subtitle')}</p>
      </div>
    </div>
    <div class="computers-actions">
      <button type="button" class="computers-button" onclick={() => (showLog = !showLog)}>
        {@html icon('terminal', 15)}
        <span>{t('computers.logs')}</span>
      </button>
      <button type="button" class="computers-button" onclick={powerOff} disabled={busy || status.phase !== 'running'}>
        {@html icon('lock', 15)}
        <span>{t('computers.power_off')}</span>
      </button>
      <button
        type="button"
        class="computers-button computers-button--danger"
        onclick={reset}
        disabled={busy || status.phase === 'checking' || status.phase === 'booting' || status.phase === 'starting'}
      >
        {@html icon('trash', 15)}
        <span>{t('computers.reset')}</span>
      </button>
    </div>
  </header>

  <div class="computers-meta">
    <span class="computers-chip">{@html icon('shield', 14)}{t('computers.account_pc', { username: currentUser.username })}</span>
    <span class="computers-chip">{@html icon('monitor', 14)}{t('computers.portable')}</span>
  </div>

  <div class="computers-stage">
    <canvas
      class="computers-canvas"
      bind:this={canvas}
      tabindex="0"
      aria-label={t('computers.display')}
      width="1280"
      height="800"
    ></canvas>

    {#if status.phase !== 'running'}
      <div class="computers-overlay" class:computers-overlay--error={status.phase === 'error'}>
        <div class="computers-overlay-card">
          <span class="computers-overlay-icon" class:computers-overlay-icon--spin={status.phase === 'booting' || status.phase === 'starting' || status.phase === 'checking'}>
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
  </div>

  {#if showLog}
    <section class="computers-log" aria-label={t('computers.logs')}>
      <div class="computers-log-title">{t('computers.logs')}</div>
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

  <p class="computers-hint">{t('computers.hint')}</p>
</div>

<style>
  .computers-page {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
    padding: 16px;
  }

  .computers-header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .computers-heading {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
  }

  .computers-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    flex: 0 0 auto;
    border-radius: 10px;
    background: var(--bg-secondary);
    color: var(--text-primary);
  }

  .computers-title {
    margin: 0;
    font-size: 1.35rem;
    line-height: 1.2;
    color: var(--text-primary);
  }

  .computers-subtitle {
    margin: 3px 0 0;
    color: var(--text-muted);
    font-size: 0.86rem;
    line-height: 1.4;
  }

  .computers-actions,
  .computers-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .computers-button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 10px;
    border: 1px solid var(--border-color, rgba(127, 127, 127, 0.28));
    border-radius: 8px;
    background: var(--bg-secondary);
    color: var(--text-primary);
    font: inherit;
    font-size: 0.8rem;
    line-height: 1;
    cursor: pointer;
  }

  .computers-button:hover:not(:disabled) {
    background: var(--bg-hover);
  }

  .computers-button:disabled {
    cursor: default;
    opacity: 0.5;
  }

  .computers-button--primary {
    border-color: transparent;
    background: var(--text-primary);
    color: var(--bg-primary);
  }

  .computers-button--primary:hover:not(:disabled) {
    background: var(--text-primary);
    opacity: 0.88;
  }

  .computers-button--danger {
    color: var(--danger-color, #dc2626);
  }

  .computers-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 8px;
    border-radius: 999px;
    background: var(--bg-secondary);
    color: var(--text-muted);
    font-size: 0.75rem;
  }

  .computers-stage {
    position: relative;
    overflow: hidden;
    width: 100%;
    aspect-ratio: 16 / 10;
    border: 1px solid var(--border-color, rgba(127, 127, 127, 0.28));
    border-radius: 12px;
    background: #0b1020;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.18);
  }

  .computers-canvas {
    display: block;
    width: 100%;
    height: 100%;
    outline: none;
    image-rendering: auto;
    touch-action: none;
    cursor: default;
  }

  .computers-overlay {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 20px;
    background: rgba(9, 12, 24, 0.72);
    color: #e5e7eb;
    backdrop-filter: blur(2px);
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

  .computers-log {
    max-height: 220px;
    overflow: auto;
    padding: 10px 12px;
    border: 1px solid var(--border-color, rgba(127, 127, 127, 0.28));
    border-radius: 10px;
    background: var(--bg-secondary);
    color: var(--text-secondary);
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.74rem;
  }

  .computers-log-title {
    margin-bottom: 6px;
    color: var(--text-muted);
    font-family: inherit;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .computers-log-lines {
    margin: 0;
    padding-left: 18px;
  }

  .computers-log-lines li {
    margin: 2px 0;
    overflow-wrap: anywhere;
  }

  .computers-log-empty {
    margin: 0;
    color: var(--text-muted);
  }

  .computers-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.76rem;
    line-height: 1.45;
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
