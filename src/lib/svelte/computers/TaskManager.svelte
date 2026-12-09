<script lang="ts">
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Flaxia
//
// Flaxia Computers Task Manager: an XP window body that lists the page's
// windows and the guest's Wayland windows (Applications), the Linux guest's
// processes (Processes), its CPU/memory samples (Performance) and its network
// adapters (Networking, only once a real adapter reports counters).
//
// unkernel's web/src has no Task Manager to port (only htop's launcher entry),
// so the look and the tab model follow the classic Task Manager. Everything
// about the machine comes in through props: this component imports no
// runtime and no page. The pure models are shell/task-manager.ts (processes)
// and shell/task-manager-samples.ts (/proc parsing, CPU/memory/network math,
// histories).
//
// Sampling: one short `sh -c` command per tick reads /proc and ps in the guest.
// It runs only while this window is open and the PC is running, and never
// faster than once a second (the guest can be busy). Histories are ring
// buffers of the samples actually taken.
import { onMount, tick } from 'svelte';
import Icon from '../../computers/shell/Icon.svelte';
import '../../computers/shell/task-manager.css';
import { type AppRow, type GuestProcess, parsePs, summarize } from '../../computers/shell/task-manager.ts';
import {
  type CpuTimes,
  cpuPercents,
  HISTORY_CAPACITY,
  type JitFacts,
  type LinkInfo,
  type MemoryFacts,
  memoryFacts,
  type NetCounters,
  type NetRate,
  netRates,
  parseCpuTimes,
  parseLinkInfo,
  parseMeminfo,
  parseNetDev,
  parseSample,
  parseUptime,
  percent,
  pushHistory,
  sampleScript,
  taskManagerTabs,
} from '../../computers/shell/task-manager-samples.ts';
import TaskManagerApplications from './TaskManagerApplications.svelte';
import TaskManagerNetworking from './TaskManagerNetworking.svelte';
import TaskManagerPerformance from './TaskManagerPerformance.svelte';
import TaskManagerProcesses from './TaskManagerProcesses.svelte';

interface GuestRunner {
  run(command: string, args?: string[]): Promise<{ stdout: string; stderr: string; exitCode: number | null }>;
}

interface TaskManagerProps {
  guest: GuestRunner | null;
  apps: AppRow[];
  machine: {
    cpus: number;
    memoryMiB: number;
    diskName: string;
    diskBytes: number;
    storage: { usage?: number; quota?: number };
    uptimeMs: number;
    /** unkernel's JIT counters, when the kernel exposes them. */
    jit?: JitFacts | null;
  };
  onendtask: (id: string) => void;
  onswitchto: (id: string) => void;
  onkill: (pid: number) => void;
  onclose: () => void;
}

let { guest, apps, machine, onendtask, onswitchto, onkill, onclose }: TaskManagerProps = $props();

// ---- tabs and keyboard ----------------------------------------------------
type TabId = 'applications' | 'processes' | 'performance' | 'networking';

let tab = $state<TabId>('applications');
let tabStripEl = $state<HTMLDivElement>();
let rootEl = $state<HTMLDivElement>();

onMount(focusTab);

function focusTab(): void {
  tabStripEl?.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)?.focus();
}

function selectTab(id: TabId): void {
  tab = id;
}

function cycleTab(delta: number): void {
  const at = tabs.findIndex((entry) => entry.id === tab);
  selectTab(tabs[(at + delta + tabs.length) % tabs.length]!.id);
}

function onTabKeydown(event: KeyboardEvent): void {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const at = tabs.findIndex((entry) => entry.id === tab);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : (at + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  selectTab(tabs[next]!.id);
  void tick().then(focusTab);
}

function onRootKeydown(event: KeyboardEvent): void {
  if (event.key === 'F5') {
    event.preventDefault();
    refreshNow();
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (aboutOpen) {
      aboutOpen = false;
      void tick().then(focusTab);
      return;
    }
    if (openMenu) {
      closeMenu(true);
      return;
    }
    onclose();
    return;
  }
  if (event.ctrlKey && (event.key === 'Tab' || event.key === 'PageDown' || event.key === 'PageUp')) {
    event.preventDefault();
    const back = event.key === 'PageUp' || (event.key === 'Tab' && event.shiftKey);
    cycleTab(back ? -1 : 1);
  }
}

// ---- the menu bar --------------------------------------------------------
type MenuId = 'file' | 'options' | 'view' | 'help';

const MENUS: readonly { id: MenuId; label: string }[] = [
  { id: 'file', label: 'File' },
  { id: 'options', label: 'Options' },
  { id: 'view', label: 'View' },
  { id: 'help', label: 'Help' },
];

/** The update speeds. XP's High is 0.5 s; here one sample is a guest command, so High is 1 s. */
type UpdateSpeed = 'high' | 'normal' | 'low' | 'paused';

const UPDATE_MS: Record<Exclude<UpdateSpeed, 'paused'>, number> = { high: 1000, normal: 2000, low: 4000 };

const SPEEDS: readonly { id: UpdateSpeed; label: string }[] = [
  { id: 'high', label: 'High' },
  { id: 'normal', label: 'Normal' },
  { id: 'low', label: 'Low' },
  { id: 'paused', label: 'Paused' },
];

let openMenu = $state<MenuId | null>(null);
let alwaysOnTop = $state(false);
let aboutOpen = $state(false);
let speed = $state<UpdateSpeed>('normal');

function toggleMenu(id: MenuId): void {
  openMenu = openMenu === id ? null : id;
}

function hoverMenu(id: MenuId): void {
  if (openMenu) openMenu = id;
}

function closeMenu(focusLabel = false): void {
  const id = openMenu;
  openMenu = null;
  if (focusLabel && id) {
    void tick().then(() => rootEl?.querySelector<HTMLButtonElement>(`[data-menu="${id}"]`)?.focus());
  }
}

function chooseMenu(action: () => void): void {
  const id = openMenu;
  openMenu = null;
  action();
  if (id) void tick().then(() => rootEl?.querySelector<HTMLButtonElement>(`[data-menu="${id}"]`)?.focus());
}

function onRootPointerDown(event: PointerEvent): void {
  if (!openMenu) return;
  if (!(event.target as HTMLElement | null)?.closest('.tm-menu')) closeMenu();
}

function onMenuLabelKeydown(event: KeyboardEvent, id: MenuId): void {
  if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    openMenu = id;
    void tick().then(() => rootEl?.querySelector<HTMLButtonElement>('.menu-popup [role^="menuitem"]')?.focus());
    return;
  }
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const at = MENUS.findIndex((entry) => entry.id === id);
  const next = MENUS[(at + (event.key === 'ArrowRight' ? 1 : -1) + MENUS.length) % MENUS.length]!;
  openMenu = next.id;
  void tick().then(() => rootEl?.querySelector<HTMLButtonElement>(`[data-menu="${next.id}"]`)?.focus());
}

function onMenuPopupKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const entries = [...(rootEl?.querySelectorAll<HTMLButtonElement>('.menu-popup [role^="menuitem"]') ?? [])];
  if (!entries.length) return;
  event.preventDefault();
  const at = entries.indexOf(document.activeElement as HTMLButtonElement);
  const delta = event.key === 'ArrowDown' ? 1 : -1;
  entries[(at + delta + entries.length) % entries.length]?.focus();
}

// ---- sampling ------------------------------------------------------------
let rows = $state<GuestProcess[]>([]);
let psError = $state('');
let loading = $state(false);
let lastUpdated = $state(0);
let cpuPct = $state(0);
let cpuCores = $state<number[]>([]);
let cpuHistory = $state<number[]>([]);
let coreHistory = $state<number[][]>([]);
let memory = $state<MemoryFacts | null>(null);
let memHistory = $state<number[]>([]);
let netCounters = $state<NetCounters[]>([]);
let netRatesList = $state<NetRate[]>([]);
let linkInfo = $state<LinkInfo[]>([]);
let netHistory = $state<Record<string, { rx: number[]; tx: number[] }>>({});
let guestUptimeSec = $state<number | null>(null);

// Not reactive: the previous raw snapshots (for deltas), the guest the state
// belongs to, and the sample generation (a stale async result is dropped).
// A snapshot is kept separately per source so one failed /proc read does not
// throw away the history of the other.
let previousStat: CpuTimes[] | null = null;
let previousNet: { counters: NetCounters[]; at: number } | null = null;
let currentGuest: GuestRunner | null = null;
let generation = 0;
let inFlight = false;

function resetSamples(): void {
  previousStat = null;
  previousNet = null;
  rows = [];
  psError = '';
  loading = false;
  lastUpdated = 0;
  cpuPct = 0;
  cpuCores = [];
  cpuHistory = [];
  coreHistory = [];
  memory = null;
  memHistory = [];
  netCounters = [];
  netRatesList = [];
  linkInfo = [];
  netHistory = {};
  guestUptimeSec = null;
}

async function sample(gen: number): Promise<void> {
  const runner = guest;
  if (!runner || inFlight) return;
  inFlight = true;
  loading = true;
  try {
    const result = await runner.run('sh', ['-c', sampleScript()]);
    if (gen !== generation) return;
    const sections = parseSample(result.stdout);
    const now = Date.now();
    const stat = parseCpuTimes(sections.stat);
    const net = parseNetDev(sections.netdev);
    if (stat.length) {
      if (previousStat) {
        const usage = cpuPercents(previousStat, stat);
        if (usage) {
          cpuPct = usage.total;
          cpuCores = usage.cores;
          cpuHistory = pushHistory(cpuHistory, usage.total, HISTORY_CAPACITY);
          coreHistory = usage.cores.map((value, index) =>
            pushHistory(coreHistory[index] ?? [], value, HISTORY_CAPACITY),
          );
        }
      }
      previousStat = stat;
    }
    if (net.length) {
      const rates = netRates(previousNet?.counters ?? [], net, previousNet ? (now - previousNet.at) / 1000 : 0);
      netRatesList = rates;
      if (previousNet) {
        const histories: Record<string, { rx: number[]; tx: number[] }> = {};
        for (const rate of rates) {
          const old = netHistory[rate.iface] ?? { rx: [], tx: [] };
          histories[rate.iface] = {
            rx: pushHistory(old.rx, rate.rxPerSec, HISTORY_CAPACITY),
            tx: pushHistory(old.tx, rate.txPerSec, HISTORY_CAPACITY),
          };
        }
        netHistory = histories;
      }
      previousNet = { counters: net, at: now };
      netCounters = net;
    }
    if (sections.link.trim()) linkInfo = parseLinkInfo(sections.link);
    guestUptimeSec = parseUptime(sections.uptime) ?? guestUptimeSec;
    const facts = memoryFacts(parseMeminfo(sections.meminfo));
    if (facts) {
      memory = facts;
      memHistory = pushHistory(memHistory, percent(facts.usedKb, facts.totalKb), HISTORY_CAPACITY);
    }
    if (sections.ps.trim() || result.exitCode === 0) rows = parsePs(sections.ps);
    psError = result.exitCode === 0 ? '' : result.stderr.trim() || `ps exited with code ${result.exitCode}`;
    lastUpdated = now;
  } catch (error) {
    if (gen === generation) psError = error instanceof Error ? error.message : String(error);
  } finally {
    inFlight = false;
    if (gen === generation) loading = false;
  }
}

// Sample while the window is open and the PC runs. The cleanup stops the
// timer and makes any in-flight result stale.
$effect(() => {
  if (guest !== currentGuest) {
    currentGuest = guest;
    resetSamples();
  }
  if (!guest) return;
  if (speed === 'paused') return;
  const interval = UPDATE_MS[speed];
  const gen = ++generation;
  const timer = setInterval(() => void sample(gen), interval);
  void sample(gen);
  return () => {
    generation += 1;
    loading = false;
    clearInterval(timer);
  };
});

function refreshNow(): void {
  if (guest) void sample(generation);
}

// ---- derived view data ---------------------------------------------------
const processTotals = $derived(summarize(rows));
const memoryPct = $derived(memory ? percent(memory.usedKb, memory.totalKb) : 0);
const commitPct = $derived(memory?.commitLimitKb ? percent(memory.committedKb ?? 0, memory.commitLimitKb) : null);
const hasNetwork = $derived(netCounters.some((entry) => entry.iface !== 'lo'));
const tabs = $derived(taskManagerTabs(hasNetwork));

// The Networking tab comes and goes with the adapter list; never stay on a
// tab that is no longer shown.
$effect(() => {
  if (!tabs.some((entry) => entry.id === tab)) tab = 'performance';
});

const statusText = $derived(
  tab === 'applications'
    ? `${apps.length} ${apps.length === 1 ? 'application' : 'applications'}`
    : tab === 'networking'
      ? `${netRatesList.filter((entry) => entry.iface !== 'lo').length} adapters`
      : cpuHistory.length
        ? `CPU Usage: ${Math.round(cpuPct)}%`
        : 'Sampling…',
);
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="task-manager"
  class:always-on-top={alwaysOnTop}
  bind:this={rootEl}
  role="application"
  aria-label="Task Manager"
  tabindex="-1"
  onkeydown={onRootKeydown}
  onpointerdown={onRootPointerDown}
>
  <div class="menu-bar" role="menubar" aria-label="Task Manager">
    {#each MENUS as menu (menu.id)}
      <div class="tm-menu" class:open={openMenu === menu.id}>
        <button
          type="button"
          class="menu-label"
          role="menuitem"
          data-menu={menu.id}
          aria-haspopup="menu"
          aria-expanded={openMenu === menu.id}
          onclick={() => toggleMenu(menu.id)}
          onpointerenter={() => hoverMenu(menu.id)}
          onkeydown={(event) => onMenuLabelKeydown(event, menu.id)}
        >{menu.label}</button>
        {#if openMenu === menu.id}
          <div
            class="menu-popup"
            role="menu"
            tabindex="-1"
            aria-label={menu.label}
            onkeydown={onMenuPopupKeydown}
          >
            {#if menu.id === 'file'}
              <button type="button" class="menu-entry" role="menuitem" onclick={() => chooseMenu(onclose)}>
                <span class="menu-check"></span>Exit
              </button>
            {:else if menu.id === 'options'}
              <button
                type="button"
                class="menu-entry"
                role="menuitemcheckbox"
                aria-checked={alwaysOnTop}
                onclick={() => chooseMenu(() => (alwaysOnTop = !alwaysOnTop))}
              >
                <span class="menu-check">{#if alwaysOnTop}<span aria-hidden="true">✓</span>{/if}</span>Always on Top
              </button>
            {:else if menu.id === 'view'}
              <button type="button" class="menu-entry" role="menuitem" onclick={() => chooseMenu(refreshNow)}>
                <span class="menu-check"></span>Refresh Now<span class="menu-accel">F5</span>
              </button>
              <div class="menu-separator" role="separator"></div>
              <div class="menu-caption">Update Speed</div>
              {#each SPEEDS as entry (entry.id)}
                <button
                  type="button"
                  class="menu-entry"
                  role="menuitemradio"
                  aria-checked={speed === entry.id}
                  onclick={() => chooseMenu(() => (speed = entry.id))}
                >
                  <span class="menu-check">{#if speed === entry.id}<span aria-hidden="true">✓</span>{/if}</span>{entry.label}
                </button>
              {/each}
            {:else}
              <button type="button" class="menu-entry" role="menuitem" onclick={() => chooseMenu(() => (aboutOpen = true))}>
                <span class="menu-check"></span>About Task Manager…
              </button>
            {/if}
          </div>
        {/if}
      </div>
    {/each}
  </div>

  <div
    class="tab-strip"
    role="tablist"
    tabindex="-1"
    aria-label="Task Manager views"
    bind:this={tabStripEl}
    onkeydown={onTabKeydown}
  >
    {#each tabs as entry (entry.id)}
      <button
        type="button"
        role="tab"
        id={`tm-tab-${entry.id}`}
        data-tab={entry.id}
        class="tab"
        aria-selected={tab === entry.id}
        aria-controls="tm-panel"
        tabindex={tab === entry.id ? 0 : -1}
        onclick={() => selectTab(entry.id)}
      >{entry.title}</button>
    {/each}
  </div>

  <div class="panel" id="tm-panel" role="tabpanel" aria-labelledby={`tm-tab-${tab}`}>
    {#if tab === 'applications'}
      <TaskManagerApplications {apps} {onendtask} {onswitchto} />
    {:else if tab === 'processes'}
      <TaskManagerProcesses
        {rows}
        {psError}
        {loading}
        {lastUpdated}
        guestRunning={!!guest}
        {onkill}
      />
    {:else if tab === 'performance'}
      <TaskManagerPerformance
        {cpuPct}
        {cpuCores}
        {cpuHistory}
        {coreHistory}
        {memory}
        {memHistory}
        processCount={processTotals.count}
        threadCount={processTotals.threads}
        jit={machine.jit ?? null}
        {guestUptimeSec}
        machineCpus={machine.cpus}
        guestRunning={!!guest}
      />
    {:else}
      <TaskManagerNetworking
        interfaces={netRatesList}
        links={linkInfo}
        history={netHistory}
        guestRunning={!!guest}
      />
    {/if}
  </div>

  <div class="status-bar">
    <span class="status-cell grow">{statusText}</span>
    <span class="status-cell">Processes: {processTotals.count}</span>
    <span class="status-cell">CPU Usage: {cpuHistory.length ? `${Math.round(cpuPct)}%` : '…'}</span>
    {#if commitPct !== null}
      <span class="status-cell">Commit Charge: {Math.round(commitPct)}%</span>
    {:else}
      <span class="status-cell">Mem Usage: {memory ? `${Math.round(memoryPct)}%` : '…'}</span>
    {/if}
  </div>

  {#if aboutOpen}
    <div class="about-layer">
      <div class="about-dialog" role="dialog" aria-modal="true" aria-label="About Task Manager">
        <div class="about-title">About Task Manager</div>
        <div class="about-body">
          <p class="about-name"><strong>Flaxia Computers Task Manager</strong></p>
          <p>Version 1.0</p>
          <p class="muted">
            Lists the page's windows, the guest's Wayland windows and the Linux processes running in this browser
            tab.
          </p>
          <div class="tm-buttons">
            <button type="button" class="xp-button" onclick={() => (aboutOpen = false)}>OK</button>
          </div>
        </div>
      </div>
    </div>
  {/if}
</div>
