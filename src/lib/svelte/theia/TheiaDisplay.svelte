<script lang="ts">
import { onMount } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';

let { runtime }: { runtime: TheiaRuntime } = $props();

let canvas = $state<HTMLCanvasElement | undefined>();
let error = $state<string | null>(null);

onMount(() => {
  let disposed = false;
  let surface: { dispose(): void; focus(): void } | null = null;
  void import('../../theia/display.ts').then(({ startDisplaySurface }) => {
    if (disposed || !canvas) return;
    try {
      surface = startDisplaySurface(canvas, runtime);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  });
  return () => {
    disposed = true;
    surface?.dispose();
    surface = null;
  };
});
</script>

<div class="theia-display">
  <canvas class="theia-display-canvas" bind:this={canvas} aria-label={$translate('theia.display')}></canvas>
  {#if error}
    <p class="theia-display-error" role="alert">{error}</p>
  {/if}
</div>

<style>
  .theia-display {
    border-radius: var(--radius-sm);
    background: var(--bg-primary);
    overflow: hidden;
  }
  .theia-display-canvas {
    display: block;
    max-width: 100%;
    height: auto;
    background: var(--bg-primary);
    outline: none;
  }
  .theia-display-canvas:focus-visible {
    box-shadow: var(--shadow-ring);
  }
  .theia-display-error {
    margin: 0;
    padding: 10px;
    color: var(--danger-text);
  }
</style>
