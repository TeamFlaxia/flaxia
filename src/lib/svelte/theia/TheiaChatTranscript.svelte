<script lang="ts">
// Theia chat transcript: calm Muse-like bubbles for user/assistant messages
// with soft attached cards for tool runs and approvals. No role labels or
// heavy borders; tool/approval details stay available in a collapsible row.
import { onDestroy } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import { groupTheiaTranscriptEntries, type TheiaTranscriptEntry } from '../../theia/chat-transcript.ts';
import { resolveThinkingPhases } from '../../theia/thinking-phases.ts';
import type { TheiaApprovalDecision } from '../../theia/types.ts';
import TheiaFrostCloud from './TheiaFrostCloud.svelte';
import TheiaThinkingLoader from './TheiaThinkingLoader.svelte';

let {
  entries,
  liveText,
  running,
  thinkingText = '',
}: {
  entries: TheiaTranscriptEntry[];
  liveText: string;
  running: boolean;
  thinkingText?: string;
} = $props();

const DECISION_KEYS: Record<TheiaApprovalDecision, string> = {
  'allow-once': 'theia.activity_decision_allow_once',
  'allow-conversation': 'theia.activity_decision_allow_conversation',
  'allow-always': 'theia.activity_decision_allow_always',
  deny: 'theia.activity_decision_deny',
};

const thinkingPhases = $derived.by(() =>
  resolveThinkingPhases(entries).map((spec) => $translate(spec.key, spec.params)),
);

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

// Content grows while streaming / tool cards / the loader change; follow only when the user is at the bottom.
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

{#snippet logCard(entry: TheiaTranscriptEntry)}
  {#if entry.role === 'tool'}
    <div class="theia-tool-card" class:is-error={entry.isError}>
      <div class="theia-card-head">
        <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('wrench', { width: '16', height: '16' })}</span>
        <div class="theia-card-meta">
          <span class="theia-tool-name">{entry.text}</span>
          {#if entry.argsDetail}
            <span class="theia-card-sub">{entry.argsDetail}</span>
          {/if}
        </div>
        <span
          class="theia-pill"
          data-tone={entry.status === 'error' ? 'danger' : entry.status === 'pending' ? 'accent' : 'success'}
        >
          {entry.status === 'error'
            ? $translate('theia.tool_error')
            : entry.status === 'pending'
              ? $translate('theia.running')
              : $translate('theia.tool_ok')}
        </span>
      </div>
      {#if entry.argsDetail || entry.detail}
        <details class="theia-card-details">
          <summary>{$translate('theia.details')}</summary>
          {#if entry.argsDetail}
            <pre class="theia-tool-detail theia-tool-args">{entry.argsDetail}</pre>
          {/if}
          {#if entry.detail}
            <pre class="theia-tool-detail">{entry.detail}</pre>
          {/if}
        </details>
      {/if}
    </div>
  {:else if entry.role === 'approval'}
    <div class="theia-approval-inline" class:is-error={entry.decision === 'deny'}>
      <div class="theia-card-head">
        <span class="theia-card-glyph" aria-hidden="true">{@html iconMarkup('shield', { width: '16', height: '16' })}</span>
        <div class="theia-card-meta">
          <span class="theia-tool-name">{$translate(entry.labelKey)}</span>
        </div>
        {#if entry.decision}
          <span class="theia-pill" data-tone={entry.decision === 'deny' ? 'danger' : 'success'}>
            {$translate(DECISION_KEYS[entry.decision])}
          </span>
        {/if}
      </div>
      <p class="theia-approval-summary">{entry.text}</p>
      {#if entry.detail || entry.cached}
        <details class="theia-card-details">
          <summary>{$translate('theia.details')}</summary>
          {#if entry.detail}
            <pre class="theia-tool-detail">{entry.detail}</pre>
          {/if}
          {#if entry.cached}
            <span class="theia-cached">{$translate('theia.activity_cached')}</span>
          {/if}
        </details>
      {/if}
    </div>
  {/if}
{/snippet}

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
    {#if group.entry && group.entry.role === 'user'}
      <div class="theia-row theia-row--user">
        <div class="theia-user-bubble">
          <p class="theia-user-text">{group.entry.text}</p>
        </div>
      </div>
    {:else if group.entry && group.entry.role === 'assistant'}
      <div class="theia-row theia-row--assistant">
        <span class="theia-assistant-avatar" aria-hidden="true">
          <TheiaFrostCloud size={26} />
        </span>
        <div class="theia-assistant-bubble">
          <p class="theia-assistant-text">{group.entry.text}</p>
        </div>
      </div>
    {/if}
    {#if group.logs.length > 0}
      <details class="theia-card-details theia-thinking-card">
        <summary>{$translate('theia.thinking_tools')}</summary>
        <div class="theia-thinking-logs">
          {#each group.logs as log (log.key)}
            {@render logCard(log)}
          {/each}
        </div>
      </details>
    {/if}
  {/each}
  {#if liveText}
    <div class="theia-row theia-row--assistant">
      <span class="theia-assistant-avatar" aria-hidden="true">
        <TheiaFrostCloud size={26} />
      </span>
      <div class="theia-assistant-bubble">
        <p class="theia-assistant-text">{liveText}</p>
      </div>
    </div>
  {/if}
  {#if running && (!liveText || thinkingText || liveLogs.length > 0)}
    <div class="theia-thinking-slot">
      <TheiaThinkingLoader phases={thinkingPhases} />
      {#if thinkingText || liveLogs.length > 0}
        <details class="theia-card-details theia-thinking-card" open>
          <summary>{$translate('theia.thinking')}</summary>
          {#if thinkingText}
            <pre class="theia-tool-detail theia-thinking-detail">{thinkingText}</pre>
          {/if}
          {#if liveLogs.length > 0}
            <div class="theia-thinking-logs">
              {#each liveLogs as log (log.key)}
                {@render logCard(log)}
              {/each}
            </div>
          {/if}
        </details>
      {/if}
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
    flex-direction: row;
    align-items: flex-end;
    gap: 8px;
  }
  .theia-assistant-avatar {
    flex-shrink: 0;
    display: block;
    margin-bottom: 2px;
    line-height: 0;
  }
  .theia-user-bubble {
    max-width: min(78%, 420px);
    border-radius: 22px 22px 8px 22px;
    background: var(--bg-input);
    padding: 10px 15px;
  }
  .theia-assistant-bubble {
    max-width: min(calc(100% - 34px), 540px);
    border-radius: 22px 22px 22px 8px;
    background: var(--bg-tertiary);
    padding: 12px 16px;
  }
  .theia-user-text,
  .theia-assistant-text {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.95rem;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-tool-card,
  .theia-approval-inline {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: min(94%, 540px);
    box-sizing: border-box;
    border-radius: 24px;
    background: var(--bg-tertiary);
    padding: 12px 14px;
  }
  .theia-tool-card.is-error,
  .theia-approval-inline.is-error {
    background: var(--danger-soft);
  }
  .theia-card-head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .theia-card-glyph {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 12px;
    background: var(--bg-elevated);
    color: var(--text-secondary);
    line-height: 0;
  }
  .theia-card-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .theia-tool-name {
    color: var(--text-primary);
    font-size: 0.9rem;
    font-weight: 600;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }
  .theia-card-sub {
    color: var(--text-muted);
    font-size: 0.78rem;
    line-height: 1.35;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .theia-pill {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    padding: 2px 9px;
    font-size: 0.7rem;
    font-weight: 600;
    white-space: nowrap;
    background: var(--bg-elevated);
    color: var(--text-secondary);
  }
  .theia-pill[data-tone='accent'],
  .theia-pill[data-tone='success'] {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-pill[data-tone='danger'] {
    background: var(--danger-soft);
    color: var(--danger-text);
  }
  .theia-card-details {
    min-width: 0;
  }
  .theia-approval-summary {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.88rem;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .theia-card-details summary {
    cursor: pointer;
    color: var(--text-secondary);
    font-size: 0.78rem;
    font-weight: 600;
  }
  .theia-tool-detail {
    margin: 6px 0 0;
    max-height: 140px;
    overflow: auto;
    border-radius: 14px;
    background: var(--bg-elevated);
    padding: 8px 10px;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 0.74rem;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-tool-args {
    max-height: 80px;
    color: var(--text-muted);
  }
  .theia-cached {
    display: block;
    margin-top: 6px;
    color: var(--text-muted);
    font-size: 0.72rem;
  }
  .theia-thinking-slot {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    align-self: flex-start;
    gap: 8px;
    min-height: 34px;
  }
  .theia-thinking-card {
    min-width: 0;
    max-width: min(100%, 540px);
  }
  .theia-thinking-logs {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 6px;
  }
  .theia-thinking-logs .theia-tool-card,
  .theia-thinking-logs .theia-approval-inline {
    width: 100%;
  }
  .theia-thinking-detail {
    max-height: 180px;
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
