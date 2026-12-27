<script lang="ts">
// Theia Goals tab: account-scoped local goals (localStorage for now) with a
// calm, Fuse-style list. "Ask Theia to plan" hands a prefilled prompt to Chat.
import { onMount } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { iconMarkup } from '../../icons.ts';
import {
  addTheiaGoal,
  loadTheiaGoals,
  removeTheiaGoal,
  setTheiaGoalStatus,
  type TheiaGoal,
} from '../../theia/goals.ts';

let {
  currentUser,
  onAskPlan,
}: {
  currentUser: { id: string; username: string };
  onAskPlan?: (prompt: string) => void;
} = $props();

let goals = $state<TheiaGoal[]>([]);
let title = $state('');

const activeGoals = $derived(goals.filter((goal) => goal.status === 'active'));
const completedGoals = $derived(goals.filter((goal) => goal.status === 'completed'));

function refresh(): void {
  goals = loadTheiaGoals(currentUser.id);
}

onMount(refresh);

function addGoal(event: SubmitEvent): void {
  event.preventDefault();
  const value = title.trim();
  if (!value) return;
  addTheiaGoal(currentUser.id, value);
  title = '';
  refresh();
}

function toggleGoal(goal: TheiaGoal): void {
  setTheiaGoalStatus(currentUser.id, goal.id, goal.status === 'active' ? 'completed' : 'active');
  refresh();
}

function deleteGoal(goal: TheiaGoal): void {
  removeTheiaGoal(currentUser.id, goal.id);
  refresh();
}

function askPlan(goal: TheiaGoal): void {
  onAskPlan?.($translate('theia.goal_plan_prompt', { title: goal.title }));
}
</script>

<section class="theia-goals" aria-label={$translate('theia.tab_goals')}>
  <p class="theia-view-subtitle">{$translate('theia.goals_subtitle')}</p>

  <form class="theia-goal-form" onsubmit={addGoal}>
    <input
      class="theia-goal-input"
      type="text"
      bind:value={title}
      placeholder={$translate('theia.goal_placeholder')}
      aria-label={$translate('theia.goal_placeholder')}
    />
    <button class="theia-pill-btn theia-pill-btn--primary" type="submit" disabled={!title.trim()}>
      {$translate('theia.goal_add')}
    </button>
  </form>

  {#if goals.length === 0}
    <div class="theia-empty-card">
      <span class="theia-empty-glyph" aria-hidden="true">{@html iconMarkup('flag', { width: '22', height: '22' })}</span>
      <h2>{$translate('theia.goal_empty_title')}</h2>
      <p>{$translate('theia.goal_empty_detail')}</p>
    </div>
  {:else}
    {#if activeGoals.length > 0}
      <div class="theia-goal-group">
        <div class="theia-group-head">
          <h2>{$translate('theia.goals_active')}</h2>
          <span class="theia-count-pill">{activeGoals.length}</span>
        </div>
        {#each activeGoals as goal (goal.id)}
          {@render goalCard(goal)}
        {/each}
      </div>
    {/if}
    {#if completedGoals.length > 0}
      <div class="theia-goal-group">
        <div class="theia-group-head">
          <h2>{$translate('theia.goals_completed')}</h2>
          <span class="theia-count-pill">{completedGoals.length}</span>
        </div>
        {#each completedGoals as goal (goal.id)}
          {@render goalCard(goal)}
        {/each}
      </div>
    {/if}
  {/if}
</section>

{#snippet goalCard(goal: TheiaGoal)}
  <article class="theia-goal-card" data-status={goal.status}>
    <div class="theia-goal-main">
      <span class="theia-goal-status" data-status={goal.status}>
        {$translate(goal.status === 'active' ? 'theia.goals_active' : 'theia.goals_completed')}
      </span>
      <h3 class="theia-goal-title">{goal.title}</h3>
    </div>
    <div class="theia-goal-actions">
      <button class="theia-goal-action" type="button" onclick={() => toggleGoal(goal)}>
        {$translate(goal.status === 'active' ? 'theia.goal_complete' : 'theia.goal_reopen')}
      </button>
      {#if goal.status === 'active'}
        <button class="theia-goal-action theia-goal-action--accent" type="button" onclick={() => askPlan(goal)}>
          {$translate('theia.goal_ask_plan')}
        </button>
      {/if}
      <button class="theia-goal-action theia-goal-action--danger" type="button" onclick={() => deleteGoal(goal)}>
        {$translate('theia.goal_delete')}
      </button>
    </div>
  </article>
{/snippet}

<style>
  .theia-goals {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .theia-view-subtitle {
    margin: 0;
    color: var(--text-secondary);
    font-size: 0.92rem;
  }
  .theia-goal-form {
    display: flex;
    align-items: center;
    gap: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    padding: 5px 5px 5px 16px;
    box-shadow: var(--shadow-xs);
  }
  .theia-goal-input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    color: var(--text-primary);
    padding: 8px 0;
    font: inherit;
    font-size: 0.95rem;
  }
  .theia-goal-input:focus {
    outline: none;
  }
  .theia-goal-form:focus-within {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .theia-pill-btn {
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 8px 16px;
    font: inherit;
    font-size: 0.88rem;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .theia-pill-btn:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .theia-pill-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .theia-pill-btn--primary {
    border-color: var(--primary);
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-pill-btn--primary:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-empty-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    border: 1px dashed var(--border);
    border-radius: var(--radius-xl);
    background: var(--bg-secondary);
    padding: 28px 18px;
    text-align: center;
  }
  .theia-empty-glyph {
    display: inline-flex;
    color: var(--accent-text);
    line-height: 0;
  }
  .theia-empty-card h2 {
    margin: 0;
    color: var(--text-primary);
    font-size: 1rem;
  }
  .theia-empty-card p {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.9rem;
  }
  .theia-goal-group {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .theia-group-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .theia-group-head h2 {
    margin: 0;
    color: var(--text-secondary);
    font-size: 0.78rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .theia-count-pill {
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-pill);
    background: var(--bg-tertiary);
    color: var(--text-muted);
    padding: 1px 8px;
    font-size: 0.72rem;
    font-weight: 600;
  }
  .theia-goal-card {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-xl);
    background: var(--bg-elevated);
    padding: 12px 14px;
    box-shadow: var(--shadow-xs);
  }
  .theia-goal-card[data-status='completed'] {
    background: var(--bg-secondary);
  }
  .theia-goal-main {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    min-width: 0;
    flex: 1 1 200px;
  }
  .theia-goal-status {
    display: inline-flex;
    border-radius: var(--radius-pill);
    background: var(--accent-soft);
    color: var(--accent-text);
    padding: 2px 9px;
    font-size: 0.68rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .theia-goal-status[data-status='completed'] {
    background: var(--bg-tertiary);
    color: var(--text-muted);
  }
  .theia-goal-title {
    margin: 0;
    color: var(--text-primary);
    font-size: 0.95rem;
    font-weight: 600;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .theia-goal-card[data-status='completed'] .theia-goal-title {
    color: var(--text-muted);
  }
  .theia-goal-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .theia-goal-action {
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--bg-elevated);
    color: var(--text-secondary);
    padding: 5px 11px;
    font: inherit;
    font-size: 0.78rem;
    cursor: pointer;
  }
  .theia-goal-action:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .theia-goal-action--accent {
    border-color: var(--accent-soft);
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .theia-goal-action--danger {
    border-color: var(--danger);
    color: var(--danger-text);
  }
  .theia-goal-action--danger:hover {
    background: var(--danger-soft);
    color: var(--danger-text);
  }
</style>
