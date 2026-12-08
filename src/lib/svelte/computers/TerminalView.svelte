<script lang="ts">
// Flaxia Computers: one Terminal window tab, its own wterm and guest pty
// (terminal.ts). Kept mounted while it is not the active tab, so its shell
// keeps running; hidden with visibility (not display) so WTerm still
// measures its host.
import { onMount } from 'svelte';
import type { ComputersRuntime } from '../../computers/runtime.ts';
import type { TerminalTab } from '../../computers/shell/terminal-tabs.ts';

let {
  tab,
  active,
  runtime,
  onerror,
}: {
  tab: TerminalTab;
  active: boolean;
  runtime: ComputersRuntime | null;
  onerror: (message: string) => void;
} = $props();

let host = $state<HTMLElement>();

onMount(() => {
  if (!host || !runtime) return;
  void runtime
    .openTerminal(tab.id, host, tab.command)
    .catch((error: unknown) => onerror(error instanceof Error ? error.message : String(error)));
});

// Shown again: its host may have been resized while it was hidden.
$effect(() => {
  if (!active) return;
  runtime?.fitTerminal(tab.id);
  runtime?.focusTerminal(tab.id);
});
</script>

<div class="computers-terminal" class:is-active={active} bind:this={host}></div>

<style>
  .computers-terminal {
    grid-area: 1 / 1;
    background: #000;
    overflow: hidden;
  }

  /* Not display:none: WTerm's ResizeObserver must keep seeing the real size. */
  .computers-terminal:not(.is-active) {
    visibility: hidden;
  }
</style>
