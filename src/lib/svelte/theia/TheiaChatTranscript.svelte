<script lang="ts">
// Theia chat transcript: calm Muse-like bubbles for user/assistant messages.
// Tool and approval logs fold into a single compact, collapsible thinking
// timeline per assistant turn; full logs stay in the Activity tab.
import { onDestroy } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import { groupTheiaTranscriptEntries, type TheiaTranscriptEntry } from '../../theia/chat-transcript.ts';
import { buildTheiaThinkingItems } from '../../theia/thinking-timeline.ts';
import TheiaFrostCloud from './TheiaFrostCloud.svelte';
import TheiaMessageContent from './TheiaMessageContent.svelte';
import TheiaThinkingPanel from './TheiaThinkingPanel.svelte';

let {
  entries,
  liveText,
  running,
  liveThinking,
  liveThoughts,
  liveTools,
  onUiAssistant,
}: {
  entries: TheiaTranscriptEntry[];
  liveText: string;
  running: boolean;
  liveThinking?: string;
  liveThoughts?: number;
  liveTools?: number;
  onUiAssistant?: (text: string) => void;
} = $props();

const liveLogs = $derived.by(() => {
  let split = entries.length;
  while (split > 0) {
    const entry = entries[split - 1];
    if (entry && (entry.role === 'tool' || entry.role === 'approval')) split -= 1;
    else break;
  }
  return entries.slice(split);
});

const groupedTranscript = $derived.by(() =>
  groupTheiaTranscriptEntries(running ? entries.slice(0, entries.length - liveLogs.length) : entries),
);

const BOTTOM_THRESHOLD = 32;

let container = $state<HTMLDivElement | null>(null);
let content = $state<HTMLDivElement | null>(null);
let following = $state(true);
let rafId = 0;
let jumpTimer: ReturnType<typeof setTimeout> | undefined;
let jumping = false;
let lastUserKey: string | undefined;

const showJump = $derived(!following && running);

function scrollToBottom(): void {
  if (!container) return;
  container.scrollTop = container.scrollHeight;
}

function scheduleFollow(): void {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    if (following) scrollToBottom();
  });
}

function handleScroll(): void {
  if (!container || jumping) return;
  const distance = container.scrollHeight - container.scrollTop - container.clientHeight;
  following = distance <= BOTTOM_THRESHOLD;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function jumpToLatest(): void {
  if (!container) return;
  following = true;
  if (prefersReducedMotion()) {
    scrollToBottom();
    return;
  }
  jumping = true;
  container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
  if (jumpTimer) clearTimeout(jumpTimer);
  jumpTimer = setTimeout(() => {
    jumping = false;
    jumpTimer = undefined;
  }, 700);
}

$effect(() => {
  entries.length;
  liveText.length;
  running;
  scheduleFollow();
});

// A new user message always jumps to the bottom, even if the user had scrolled up.
$effect(() => {
  const last = entries[entries.length - 1];
  if (last?.role === 'user' && last.key !== lastUserKey) {
    lastUserKey = last.key;
    following = true;
    scheduleFollow();
  }
});

// Content grows while streaming / the thinking timeline / the loader change; follow only when the user is at the bottom.
$effect(() => {
  const el = content;
  if (!el || typeof ResizeObserver === 'undefined') return;
  const ro = new ResizeObserver(() => scheduleFollow());
  ro.observe(el);
  return () => ro.disconnect();
});

onDestroy(() => {
  if (rafId) cancelAnimationFrame(rafId);
  if (jumpTimer) clearTimeout(jumpTimer);
});
</script>

<div class="theia-transcript-shell">
  <div
    class="theia-transcript"
    role="log"
    aria-live="polite"
    bind:this={container}
    onscroll={handleScroll}
  >
    <div class="theia-transcript-content" bind:this={content}>
  {#if entries.length === 0 && !liveText && !running}
    <div class="theia-chat-welcome">
      <TheiaFrostCloud size={112} background={false} />
      <p class="theia-chat-empty">{$translate('theia.chat_greeting')}</p>
    </div>
  {/if}
  {#each groupedTranscript as group (group.key)}
    {#if group.logs.length > 0}
      <TheiaThinkingPanel
        items={buildTheiaThinkingItems(group.logs)}
        durationMs={group.entry?.role === 'assistant' ? (group.entry.elapsedMs ?? null) : null}
      />
    {/if}
    {#if group.entry && group.entry.role === 'user'}
      <div class="theia-row theia-row--user">
        <div class="theia-user-bubble">
          <p class="theia-user-text">{group.entry.text}</p>
        </div>
      </div>
    {:else if group.entry && group.entry.role === 'assistant'}
      <div class="theia-row theia-row--assistant">
        <div class="theia-assistant-bubble">
          <TheiaMessageContent
            text={group.entry.text}
            variant="assistant"
            streaming={false}
            onAssistant={onUiAssistant}
          />
        </div>
      </div>
    {/if}
  {/each}
  {#if running && (!liveText || liveLogs.length > 0)}
    <div class="theia-thinking-slot">
      <TheiaThinkingPanel
        items={buildTheiaThinkingItems(liveLogs, {
          running: true,
          thinking: liveLogs.length === 0 || Boolean((liveThinking ?? '').trim()),
        })}
        running={true}
        thoughts={liveThoughts}
        tools={liveTools}
        {liveThinking}
      />
      {#if !liveText}
        <div class="theia-generation-tail theia-generation-tail--thinking" aria-hidden="true">
          <TheiaFrostCloud size={22} background={false} />
        </div>
      {/if}
    </div>
  {/if}
  {#if liveText}
    <div class="theia-row theia-row--assistant">
      <div class="theia-assistant-bubble">
        <TheiaMessageContent
          text={liveText}
          variant="assistant"
          streaming={running}
          onAssistant={onUiAssistant}
        />
        {#if running}
          <div class="theia-generation-tail" aria-hidden="true">
            <TheiaFrostCloud size={22} background={false} />
          </div>
        {/if}
      </div>
    </div>
  {/if}
  <div class="theia-sentinel" aria-hidden="true"></div>
  </div>
  </div>
  {#if showJump}
    <button type="button" class="theia-jump" onclick={jumpToLatest}>
      <span class="theia-jump-glyph" aria-hidden="true">
        {@html iconMarkup('chevron-down', { width: '16', height: '16' })}
      </span>
      <span>{$translate('theia.jump_to_latest')}</span>
    </button>
  {/if}
</div>

<style>
  .theia-transcript-shell {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }
  .theia-transcript {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 4px 2px 8px;
    scrollbar-width: thin;
  }
  .theia-transcript-content {
    display: flex;
    flex-direction: column;
    flex: 1 0 auto;
    gap: 8px;
  }
  .theia-sentinel {
    flex: none;
    height: 1px;
    margin-top: -8px;
  }
  .theia-chat-welcome {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    margin: auto;
    padding: 24px 8px;
  }
  .theia-chat-empty {
    margin: 0;
    max-width: 300px;
    color: var(--text-secondary);
    font-family: var(--font-display);
    font-size: 1.05rem;
    line-height: 1.5;
    text-align: center;
  }
  .theia-row {
    display: flex;
    flex-direction: column;
  }
  .theia-row--user {
    align-items: flex-end;
  }
  .theia-row--assistant {
    align-items: flex-start;
  }
  .theia-user-bubble {
    max-width: min(78%, 420px);
    border-radius: 22px 22px 8px 22px;
    background: var(--bg-input);
    padding: 10px 15px;
  }
  .theia-assistant-bubble {
    max-width: min(94%, 540px);
    border-radius: 22px 22px 22px 8px;
    background: var(--bg-tertiary);
    padding: 12px 16px;
  }
  .theia-generation-tail {
    display: flex;
    justify-content: flex-end;
    margin-top: 6px;
    line-height: 0;
    pointer-events: none;
  }
  .theia-generation-tail--thinking {
    justify-content: flex-start;
    margin-top: 2px;
    padding-left: 4px;
  }
  .theia-user-text {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.95rem;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-thinking-slot {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    width: 100%;
    max-width: 540px;
    min-width: 0;
  }
  .theia-jump {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    z-index: 2;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    box-shadow: var(--shadow-sm);
    padding: 6px 12px;
    font-family: var(--font-sans);
    font-size: 0.78rem;
    font-weight: 600;
    line-height: 1.2;
    white-space: nowrap;
    cursor: pointer;
  }
  .theia-jump:hover {
    background: var(--bg-hover);
  }
  .theia-jump:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .theia-jump-glyph {
    display: grid;
    place-items: center;
    line-height: 0;
  }
</style>
