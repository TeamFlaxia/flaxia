<script lang="ts">
// Theia message content: preserves ChatML/plain-text rendering while splitting
// fenced or bare OpenUI Lang programs out to TheiaOpenUiMessage. Fenced
// openui-lang regions stay hidden while their fence is open and render once
// closed; a turn that ends with an unclosed fence falls back to escaped source.
import { openUiRenderDecision, splitOpenUiSegments } from '../../theia/openui/detect.ts';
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
      {@const openUiDecision = segment.kind === 'openui' ? openUiRenderDecision(segment, streaming) : null}
      {#if segment.kind === 'text'}
        <TheiaChatContent text={segment.text} {variant} />
      {:else if openUiDecision === 'widget'}
        <TheiaOpenUiMessage
          source={segment.source}
          streaming={false}
          {onAssistant}
        />
      {:else if openUiDecision === 'fallback'}
        <pre class="theia-openui-fallback">{segment.source}</pre>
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
</style>
