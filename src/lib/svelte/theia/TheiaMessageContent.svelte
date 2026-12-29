<script lang="ts">
// Theia message content: preserves ChatML/plain-text rendering while splitting
// fenced or bare OpenUI Lang programs out to TheiaOpenUiMessage.
import { splitOpenUiSegments } from '../../theia/openui/detect.ts';
import TheiaChatContent from './TheiaChatContent.svelte';
import TheiaOpenUiMessage from './TheiaOpenUiMessage.svelte';

let {
  text,
  variant = 'assistant',
  streaming = false,
  onAssistant,
}: {
  text: string;
  variant?: 'assistant' | 'user';
  streaming?: boolean;
  onAssistant?: (text: string) => void;
} = $props();

const segments = $derived(splitOpenUiSegments(text, { streaming }));
const hasOpenUi = $derived(segments.some((segment) => segment.kind === 'openui'));
</script>

{#if !hasOpenUi}
  <TheiaChatContent {text} {variant} />
{:else}
  <div class="theia-message-content">
    {#each segments as segment, index (index)}
      {#if segment.kind === 'text'}
        <TheiaChatContent text={segment.text} {variant} />
      {:else}
        <TheiaOpenUiMessage
          source={segment.source}
          streaming={streaming && !segment.closed}
          {onAssistant}
        />
      {/if}
    {/each}
  </div>
{/if}

<style>
  .theia-message-content {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    max-width: 100%;
  }
</style>
