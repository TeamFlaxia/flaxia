<script lang="ts">
// Escaped chat message content: plain text keeps the existing bubble markup,
// while ChatML messages render as calm role-labelled blocks with raw tokens
// hidden. Streaming-incomplete turns render as soon as they have text.
import { translate } from '../../i18n-svelte.ts';
import { parseChatMl } from '../../theia/chatml.ts';
import TheiaMarkdown from './TheiaMarkdown.svelte';

let {
  text,
  variant = 'assistant',
}: {
  text: string;
  variant?: 'assistant' | 'user';
} = $props();

const ROLE_KEYS: Record<string, string> = {
  system: 'theia.chatml_system',
  developer: 'theia.chatml_developer',
  user: 'theia.chatml_user',
  assistant: 'theia.chatml_assistant',
  tool: 'theia.chatml_tool',
};

function roleLabel(role: string, t: (key: string) => string): string {
  const key = ROLE_KEYS[role];
  return key ? t(key) : role;
}

const parsed = $derived(parseChatMl(text));
const segments = $derived(parsed.segments.filter((segment) => segment.text.length > 0));
</script>

{#if !parsed.isChatMl}
  {#if variant === 'user'}
    <p class="theia-user-text">{text}</p>
  {:else}
    <TheiaMarkdown text={text} />
  {/if}
{:else if segments.length > 0}
  <div class="theia-chatml">
    {#each segments as segment (segment.key)}
      <section
        class="theia-chatml__segment"
        data-role={segment.role}
        data-complete={segment.complete ? 'true' : 'false'}
      >
        <span class="theia-chatml__role">{roleLabel(segment.role, $translate)}</span>
        <div class="theia-chatml__text">
          {#if variant === 'user'}
            <p class="theia-user-text">{segment.text}</p>
          {:else}
            <TheiaMarkdown text={segment.text} />
          {/if}
        </div>
      </section>
    {/each}
  </div>
{/if}

<style>
  .theia-user-text {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.95rem;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-chatml {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    max-width: 100%;
  }
  .theia-chatml__segment {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    max-width: 100%;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-elevated);
    padding: 8px 10px;
  }
  .theia-chatml__segment[data-role='assistant'] {
    border-color: var(--accent-soft);
  }
  .theia-chatml__segment[data-role='user'] {
    background: var(--bg-secondary);
  }
  .theia-chatml__role {
    align-self: flex-start;
    border-radius: var(--radius-pill);
    background: var(--bg-secondary);
    padding: 1px 7px;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 0.68rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    line-height: 1.4;
    text-transform: uppercase;
  }
  .theia-chatml__segment[data-role='assistant'] .theia-chatml__role {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-chatml__segment[data-role='user'] .theia-chatml__role {
    background: var(--bg-elevated);
    color: var(--text-primary);
  }
  .theia-chatml__text {
    min-width: 0;
    color: var(--text-primary);
    font-size: 0.95rem;
    line-height: 1.5;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
</style>
