<script lang="ts">
import { onDestroy, onMount } from 'svelte';
import { formatCount } from '../format.ts';
import { t } from '../i18n.ts';
import { nativeApiHref } from '../native-api.ts';
import { castPollVote } from '../poll/vote.ts';
import { isPollExpired, shouldShowPollResults, shouldShowPollTotals } from '../poll-state.ts';
import { showToast } from '../toast.ts';

export interface PollData {
  id: string;
  question: string;
  userVote: string | null;
  expired?: boolean;
  multipleChoice: boolean;
  endsAt?: string | null;
  imageKey?: string | null;
  options: Array<{ id: string; label: string; votes_count?: number }>;
}

let initial: PollData = $props();

let state = $state<PollData>(initial);
let voting = $state(false);
let revealed = $state(false);

const pollImageUrl = $derived(state.imageKey ? nativeApiHref(`/api/images/${state.imageKey}`) : null);
const hasVoted = $derived(Boolean(state.userVote));
const expired = $derived(isPollExpired(state));
const showResults = $derived(shouldShowPollResults(state, hasVoted));
const showTotals = $derived(shouldShowPollTotals(state, state.options, hasVoted));
const canChangeVote = $derived(hasVoted && !expired);
const totalVotes = $derived(
  showTotals ? state.options.reduce((sum, option) => sum + Number(option.votes_count || 0), 0) : 0,
);
const maxVotes = $derived(
  showTotals ? state.options.reduce((max, option) => Math.max(max, Number(option.votes_count || 0)), 0) : 0,
);
const footerText = $derived.by(() => {
  const parts: string[] = [];
  if (showTotals) {
    const total = totalVotes;
    parts.push(
      total === 1
        ? t('poll.votes', { count: formatCount(total) })
        : t('poll.votes_plural', { count: formatCount(total) }),
    );
    if (hasVoted) parts.push(t('poll.voted'));
    if (canChangeVote) parts.push(t('poll.click_to_change'));
  }
  if (state.endsAt && !expired) parts.push(t('poll.remaining', { time: formatRemainingTime(state.endsAt) }));
  return parts.join(' · ');
});

function formatRemainingTime(endsAt: string): string {
  const diff = new Date(endsAt).getTime() - Date.now();
  if (diff <= 0) return t('poll.ended');
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(hours / 24);
  const minutes = Math.floor((diff % 3600000) / 60000);
  if (days > 0) return t('poll.remaining_days', { count: days });
  if (hours > 0) return t('poll.remaining_hours', { count: hours });
  if (minutes > 0) return t('poll.remaining_minutes', { count: minutes });
  return t('poll.remaining_less_minute');
}

async function castVote(optionId: string): Promise<void> {
  if (voting) return;
  voting = true;
  try {
    const data = await castPollVote(state.id, optionId);
    if (data) state = { ...state, options: data.options, userVote: data.userVote };
  } catch (error) {
    console.error('Vote failed:', error);
    showToast(t('poll.vote_error'), true);
  } finally {
    voting = false;
  }
}

function percentage(option: PollData['options'][number]): number {
  return totalVotes > 0 ? Math.round((Number(option.votes_count || 0) / totalVotes) * 100) : 0;
}

onMount(() => {
  const raf = requestAnimationFrame(() => (revealed = true));
  return () => cancelAnimationFrame(raf);
});

let expiryTimer: ReturnType<typeof setTimeout> | null = null;
$effect(() => {
  if (expiryTimer) clearTimeout(expiryTimer);
  if (!state.endsAt || isPollExpired(state)) return;
  const endTime = Date.parse(state.endsAt);
  if (!Number.isFinite(endTime)) return;
  const remaining = endTime - Date.now();
  if (remaining <= 0) {
    state = { ...state, expired: true };
    return;
  }
  expiryTimer = setTimeout(
    () => {
      state = { ...state, expired: true };
    },
    Math.min(remaining, 2_147_483_647),
  );
});

onDestroy(() => {
  if (expiryTimer) clearTimeout(expiryTimer);
});
</script>

<div class="post-poll" class:is-expired={expired}>
  <div class="poll-question">{state.question}</div>
  {#if expired}<div class="poll-ended-badge">{t('poll.ended')}</div>{/if}
  {#if pollImageUrl}
    <div class="post-poll-image">
      <img src={pollImageUrl} alt={t('poll.image_alt')} loading="lazy" />
    </div>
  {/if}
  <div class="poll-options">
    {#each state.options as option (option.id)}
      {@const own = option.id === state.userVote}
      {@const clickable = !expired && !own && !voting}
      {@const leading = showTotals && totalVotes > 0 && Number(option.votes_count) > 0 && Number(option.votes_count) === maxVotes}
      <div
        class="poll-option"
        class:is-clickable={clickable}
        class:is-voted={own}
        class:is-leading={leading}
        role={clickable ? 'button' : undefined}
        tabindex={clickable ? '0' : undefined}
        aria-label={option.label}
        onclick={(e) => { e.stopPropagation(); if (clickable) void castVote(option.id); }}
        onkeydown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          e.stopPropagation();
          if (clickable) void castVote(option.id);
        }}
      >
        <div class="poll-bar" style="transform: scaleX({revealed ? percentage(option) / 100 : 0})"></div>
        <span class="poll-option-label">
          <span class="poll-option-text">{option.label}</span>
          {#if showTotals}
            <span class="poll-option-pct">{percentage(option)}%{#if own}<span class="poll-voted-check" aria-hidden="true">✓</span>{/if}</span>
          {/if}
        </span>
      </div>
    {/each}
  </div>
  <div class="post-poll-footer">{footerText}</div>
</div>

<style>
  .post-poll-image {
    margin-bottom: 8px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
  }

  .post-poll-image img {
    display: block;
    width: 100%;
    height: auto;
    max-height: 320px;
    object-fit: contain;
  }

  .post-poll.is-expired .post-poll-image {
    opacity: 0.85;
  }
</style>
