<script lang="ts">
// Svelte wrapper for Theia's upstream OpenUI renderer (docs/theia.md
// §Generative UI). The React island (React 19 + @openuidev/intelligent-ui)
// is loaded lazily from a browser-only effect, so standard chat never ships
// or executes React during SSR. Upstream Renderer handles parsing, streaming
// and all 52 components/59 functions; HtmlView is sandboxed by upstream
// (allow-scripts + CSP) and YouTube is overridden in library.ts with an
// opaque-origin sandbox (scripts + popups only).
import { onDestroy } from 'svelte';
import { translate } from '../../i18n-svelte.ts';

let {
  source,
  streaming = false,
  onAssistant,
}: {
  source: string;
  streaming?: boolean;
  onAssistant?: (text: string) => void;
} = $props();

interface OpenUiRendererHandleLike {
  update(source: string, streaming: boolean): void;
  setTheme(mode: 'light' | 'dark'): void;
  destroy(): void;
}

let mount: HTMLDivElement | undefined = $state();
let handle: OpenUiRendererHandleLike | null = null;
let loading = $state(true);
let failed = $state(false);
let loadStarted = false;
let disposed = false;

function handleRenderError(): void {
  failed = true;
  queueMicrotask(() => {
    handle?.destroy();
    handle = null;
  });
}

async function loadRenderer(): Promise<void> {
  if (loadStarted) return;
  loadStarted = true;
  try {
    const reactRenderer = await import('../../theia/openui/react-renderer.ts');
    if (disposed || !mount) return;
    // Namespace call on purpose: tests/legacy-adapters.test.ts ratchets bare
    // create* factories mounted from Svelte (see LEGACY_ADAPTERS.md); the
    // React island stays an explicit, dot-accessed exception like main's
    // `runtime.createOpenUiSession()` was.
    handle = reactRenderer.createOpenUiRenderer(mount, {
      onAssistant: (text) => onAssistant?.(text),
      onRenderError: handleRenderError,
    });
    handle.update(source, streaming === true);
  } catch {
    if (!disposed) failed = true;
  } finally {
    if (!disposed) loading = false;
  }
}

$effect(() => {
  const nextSource = source;
  const nextStreaming = streaming === true;
  void nextSource;
  void nextStreaming;
  if (typeof window === 'undefined' || !mount || failed) return;
  if (!loadStarted) {
    void loadRenderer();
    return;
  }
  if (handle) handle.update(nextSource, nextStreaming);
});

onDestroy(() => {
  disposed = true;
  handle?.destroy();
  handle = null;
});
</script>

<div class="theia-openui" class:theia-openui--streaming={streaming}>
  {#if failed}
    <p class="theia-openui-fallback-caption">{$translate('theia.openui_fallback')}</p>
    <pre class="theia-openui-fallback">{source}</pre>
  {:else}
    {#if loading}
      <div class="theia-openui-loading" role="status" aria-label={$translate('theia.openui_rendering')}>
        <span class="theia-openui-loading-dot"></span>
        <span class="theia-openui-loading-dot"></span>
        <span class="theia-openui-loading-dot"></span>
      </div>
    {/if}
    <div class="theia-openui-mount" bind:this={mount}></div>
  {/if}
</div>

<style>
  .theia-openui {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    max-width: 100%;
    color: var(--text-primary);
    font-family: var(--font-sans);
    font-size: 0.92rem;
    line-height: 1.45;
  }
  .theia-openui-mount {
    min-width: 0;
    max-width: 100%;
  }
  .theia-openui-loading {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 0;
  }
  .theia-openui-loading-dot {
    width: 6px;
    height: 6px;
    border-radius: var(--radius-pill);
    background: var(--text-muted);
    animation: theia-openui-pulse 1.1s var(--ease-standard) infinite;
  }
  .theia-openui-loading-dot:nth-child(2) {
    animation-delay: 0.15s;
  }
  .theia-openui-loading-dot:nth-child(3) {
    animation-delay: 0.3s;
  }
  @keyframes theia-openui-pulse {
    0%,
    80%,
    100% {
      opacity: 0.3;
    }
    40% {
      opacity: 1;
    }
  }
  .theia-openui-fallback-caption {
    margin: 0 0 4px;
    color: var(--text-muted);
    font-size: 0.72rem;
    line-height: 1.35;
  }
  .theia-openui-fallback {
    margin: 0;
    max-width: 100%;
    max-height: 280px;
    overflow: auto;
    box-sizing: border-box;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 8px 10px;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  @media (prefers-reduced-motion: reduce) {
    .theia-openui-loading-dot {
      animation: none;
      opacity: 0.6;
    }
  }
</style>
