<script lang="ts">
// biome-ignore lint/correctness/noUnusedImports: rendered in the markup
import { type ComputersIconName, icon } from './icons.ts';

interface Props {
  name: ComputersIconName;
  size?: number;
  opts?: Record<string, unknown>;
  class?: string;
}

// biome-ignore lint/correctness/noUnusedVariables: rendered in the markup
let { name, size = 16, opts = {}, class: className = '' }: Props = $props();
</script>

{#if className}
  <span class={className}>{@html icon(name, size, opts)}</span>
{:else}
  {@html icon(name, size, opts)}
{/if}
