<script lang="ts">
// The XP Task Manager's Processes tab: the guest's process table from ps,
// sortable by every column, filterable, with End Process killing the selected
// PID in the guest (the one action the runtime can really perform).
import Icon from '../../computers/shell/Icon.svelte';
import {
  filterProcesses,
  formatCpuTime,
  formatKb,
  type GuestProcess,
  type ProcessSort,
  sortProcesses,
} from '../../computers/shell/task-manager.ts';

interface Props {
  rows: GuestProcess[];
  psError: string;
  loading: boolean;
  lastUpdated: number;
  guestRunning: boolean;
  onkill: (pid: number) => void;
}

let { rows, psError, loading, lastUpdated, guestRunning, onkill }: Props = $props();

let filter = $state('');
let sortKey = $state<ProcessSort>('pid');
let sortDir = $state<1 | -1>(1);
let selectedPid = $state<number | null>(null);
let table = $state<HTMLTableElement>();

const visible = $derived(sortProcesses(filterProcesses(rows, filter), sortKey, sortDir));
const selected = $derived(visible.find((process) => process.pid === selectedPid) ?? null);

// ComputersPage runs guest commands as the desktop user ("user"), so only
// that user's processes can really be signalled; the button says so instead
// of offering a kill that would fail with EPERM.
const KILL_USER = 'user';
const canEnd = $derived(selected !== null && selected.user === KILL_USER);

function sortBy(key: ProcessSort): void {
  if (sortKey === key) {
    sortDir = sortDir === 1 ? -1 : 1;
    return;
  }
  sortKey = key;
  sortDir = key === 'cpu' || key === 'mem' || key === 'rss' || key === 'time' || key === 'threads' ? -1 : 1;
}

function move(delta: number): void {
  if (!visible.length) return;
  const at = visible.findIndex((process) => process.pid === selectedPid);
  const from = at < 0 ? (delta > 0 ? -1 : visible.length) : at;
  const next = Math.min(visible.length - 1, Math.max(0, from + delta));
  selectedPid = visible[next]!.pid;
}

function endProcess(): void {
  if (canEnd && selected) onkill(selected.pid);
}

function onClick(event: MouseEvent): void {
  const row = (event.target as HTMLElement | null)?.closest<HTMLTableRowElement>('tr[data-pid]');
  if (!row?.dataset.pid) return;
  selectedPid = Number(row.dataset.pid);
  table?.focus();
}

function onKeydown(event: KeyboardEvent): void {
  // A sort header's button keeps its own Enter/arrow behaviour.
  if ((event.target as HTMLElement | null)?.closest('button')) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    move(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    move(-1);
  } else if (event.key === 'Home') {
    event.preventDefault();
    selectedPid = visible[0]?.pid ?? null;
  } else if (event.key === 'End') {
    event.preventDefault();
    selectedPid = visible.at(-1)?.pid ?? null;
  } else if (event.key === 'Enter') {
    event.preventDefault();
    endProcess();
  }
}

const clockOf = (ms: number): string => {
  const date = new Date(ms);
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((part) => String(part).padStart(2, '0')).join(':');
};
</script>

{#snippet header(key: ProcessSort, label: string)}
  <th scope="col" aria-sort={sortKey === key ? (sortDir === 1 ? 'ascending' : 'descending') : 'none'}>
    <button type="button" class="tm-sort" onclick={() => sortBy(key)}>
      <span>{label}</span>
      {#if sortKey === key}<span class="tm-sort-arrow" aria-hidden="true">{sortDir === 1 ? '▲' : '▼'}</span>{/if}
    </button>
  </th>
{/snippet}

{#if guestRunning}
  <div class="tm-tab-body">
    <div class="tm-filter-row">
      <label class="tm-filter-label" for="tm-filter">Filter:</label>
      <input id="tm-filter" class="xp-input" type="text" placeholder="Image name, PID or user" bind:value={filter} />
      {#if psError}<span class="tm-ps-error" title={psError}>{psError}</span>{/if}
    </div>
    <div class="tm-table-scroll">
      <table
        class="tm-table tm-process-table"
        role="grid"
        tabindex="0"
        aria-label="Processes"
        bind:this={table}
        onclick={onClick}
        onkeydown={onKeydown}
      >
        <colgroup>
          <col class="tm-col-command" />
          <col class="tm-col-pid" />
          <col class="tm-col-user" />
          <col class="tm-col-cpu" />
          <col class="tm-col-time" />
          <col class="tm-col-mem" />
        </colgroup>
        <thead>
          <tr>
            {@render header('command', 'Image Name')}
            {@render header('pid', 'PID')}
            {@render header('user', 'User')}
            {@render header('cpu', 'CPU')}
            {@render header('time', 'CPU Time')}
            {@render header('rss', 'Mem Usage')}
          </tr>
        </thead>
        <tbody>
          {#if visible.length}
            {#each visible as process (process.pid)}
              <tr data-pid={process.pid} class:selected={process.pid === selectedPid}>
                <td class="ellipsis" title={`${process.command} (${process.threads} threads)`}>
                  {process.command}
                </td>
                <td class="num">{process.pid}</td>
                <td class="ellipsis" title={process.user}>{process.user}</td>
                <td class="num">{process.cpu.toFixed(1)}</td>
                <td class="num">{formatCpuTime(process.cpuTimeSec)}</td>
                <td class="num">{formatKb(process.rssKb)}</td>
              </tr>
            {/each}
          {:else}
            <tr class="empty">
              <td colspan="6">{rows.length ? 'No processes match the filter.' : 'No processes reported.'}</td>
            </tr>
          {/if}
        </tbody>
      </table>
    </div>
    <div class="tm-footer">
      <span class="muted">
        {#if selected && !canEnd}
          {selected.command} runs as {selected.user}; the PC runs commands as {KILL_USER}.
        {:else if loading}
          Updating…
        {:else if lastUpdated}
          Updated {clockOf(lastUpdated)}
        {:else}
          Not updated yet
        {/if}
      </span>
      <button type="button" class="xp-button" disabled={!canEnd} onclick={endProcess}>End Process</button>
    </div>
  </div>
{:else}
  <div class="tm-notice">
    <span class="tm-notice-icon"><Icon name="activity" size={22} /></span>
    <div>
      <p class="tm-notice-title">Flaxia Computers is not running</p>
      <p class="muted">Start the PC to see its Linux processes here.</p>
    </div>
  </div>
{/if}
