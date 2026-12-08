<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedImports: used in the Svelte markup
// biome-ignore-all lint/correctness/noUnusedVariables: used in the Svelte markup
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Flaxia
//
// Flaxia Computers Task Manager: an XP window body that lists the page's
// windows and the guest's Wayland windows (Applications), the Linux guest's
// processes (Processes) and the machine's meters (Performance).
//
// unkernel's web/src has no Task Manager to port (only htop's launcher entry),
// so the look and the tab model follow Windows XP's Task Manager. Everything
// about the machine comes in through props: this component imports no
// runtime and no page. The pure process model is shell/task-manager.ts.
import { onMount, tick } from 'svelte';
import { fmtBytes, fmtUptime } from '../../computers/shell/format.ts';
import Icon from '../../computers/shell/Icon.svelte';
import { COMPUTERS_ICONS, type ComputersIconName } from '../../computers/shell/icons.ts';
import {
  type AppRow,
  appStatus,
  filterProcesses,
  formatKb,
  type GuestProcess,
  type ProcessSort,
  PS_ARGS,
  parsePs,
  sortProcesses,
  summarize,
} from '../../computers/shell/task-manager.ts';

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
  };
  onendtask: (id: string) => void;
  onswitchto: (id: string) => void;
  onkill: (pid: number) => void;
  onclose: () => void;
}

let { guest, apps, machine, onendtask, onswitchto, onkill, onclose }: TaskManagerProps = $props();

// ---- tabs and keyboard ----------------------------------------------------
type TabId = 'applications' | 'processes' | 'performance';

const TABS: readonly { id: TabId; title: string }[] = [
  { id: 'applications', title: 'Applications' },
  { id: 'processes', title: 'Processes' },
  { id: 'performance', title: 'Performance' },
];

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
  const at = TABS.findIndex((entry) => entry.id === tab);
  selectTab(TABS[(at + delta + TABS.length) % TABS.length]!.id);
}

function onTabKeydown(event: KeyboardEvent): void {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const at = TABS.findIndex((entry) => entry.id === tab);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? TABS.length - 1
        : (at + (event.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length;
  selectTab(TABS[next]!.id);
  void tick().then(focusTab);
}

function onRootKeydown(event: KeyboardEvent): void {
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

let openMenu = $state<MenuId | null>(null);
let alwaysOnTop = $state(false);
let aboutOpen = $state(false);
let lastUpdated = $state(0);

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

function refreshView(): void {
  if (tab === 'processes') void refresh();
  else lastUpdated = Date.now();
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

// ---- applications -------------------------------------------------------
let selectedAppId = $state<string | null>(null);
let appTable = $state<HTMLTableElement>();

const selectedAppIndex = $derived(apps.findIndex((app) => app.id === selectedAppId));
const selectedApp = $derived(apps[Math.max(selectedAppIndex, 0)] ?? null);

const iconFor = (name: string): ComputersIconName =>
  Object.hasOwn(COMPUTERS_ICONS, name) ? (name as ComputersIconName) : 'display';

function moveApp(delta: number): void {
  if (!apps.length) return;
  const at = Math.max(
    0,
    apps.findIndex((app) => app.id === selectedApp?.id),
  );
  const next = Math.min(apps.length - 1, Math.max(0, at + delta));
  selectedAppId = apps[next]!.id;
}

function endTask(): void {
  if (selectedApp) onendtask(selectedApp.id);
}

function switchTo(): void {
  if (selectedApp) onswitchto(selectedApp.id);
}

function appIdAt(event: MouseEvent): string | null {
  const row = (event.target as HTMLElement | null)?.closest<HTMLTableRowElement>('tr[data-app-id]');
  return row?.dataset.appId ?? null;
}

function onAppClick(event: MouseEvent): void {
  const id = appIdAt(event);
  if (!id) return;
  selectedAppId = id;
  appTable?.focus();
}

function onAppDblClick(event: MouseEvent): void {
  const id = appIdAt(event);
  if (!id) return;
  selectedAppId = id;
  onswitchto(id);
}

function onAppKeydown(event: KeyboardEvent): void {
  if ((event.target as HTMLElement | null)?.closest('button')) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveApp(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveApp(-1);
  } else if (event.key === 'Home') {
    event.preventDefault();
    selectedAppId = apps[0]?.id ?? null;
  } else if (event.key === 'End') {
    event.preventDefault();
    selectedAppId = apps.at(-1)?.id ?? null;
  } else if (event.key === 'Enter') {
    event.preventDefault();
    switchTo();
  }
}

// ---- processes ----------------------------------------------------------
const POLL_MS = 2000;

let rows = $state<GuestProcess[]>([]);
let psError = $state('');
let loading = $state(false);
let filter = $state('');
let sortKey = $state<ProcessSort>('pid');
let sortDir = $state<1 | -1>(1);
let selectedPid = $state<number | null>(null);
let processTable = $state<HTMLTableElement>();
let request = 0;

async function refresh(): Promise<void> {
  const runner = guest;
  if (!runner) return;
  const id = ++request;
  loading = true;
  try {
    const result = await runner.run('ps', PS_ARGS);
    if (id !== request) return;
    rows = parsePs(result.stdout);
    psError = result.exitCode === 0 ? '' : result.stderr.trim() || `ps exited with code ${result.exitCode}`;
  } catch (error) {
    if (id === request) psError = error instanceof Error ? error.message : String(error);
  } finally {
    if (id === request) {
      loading = false;
      lastUpdated = Date.now();
    }
  }
}

// Poll while the Processes tab is shown and the guest is running; the
// cleanup clears the interval when the tab changes or the component goes.
$effect(() => {
  if (!guest) {
    request += 1;
    loading = false;
    rows = [];
    selectedPid = null;
    psError = '';
    return;
  }
  if (tab !== 'processes') return;
  void refresh();
  const timer = setInterval(() => {
    if (!loading) void refresh();
  }, POLL_MS);
  return () => clearInterval(timer);
});

const visible = $derived(sortProcesses(filterProcesses(rows, filter), sortKey, sortDir));
const totals = $derived(summarize(rows));
const selectedProcess = $derived(visible.find((process) => process.pid === selectedPid) ?? null);

function sortBy(key: ProcessSort): void {
  if (sortKey === key) {
    sortDir = sortDir === 1 ? -1 : 1;
    return;
  }
  sortKey = key;
  sortDir = key === 'cpu' || key === 'mem' || key === 'rss' ? -1 : 1;
}

function moveProcess(delta: number): void {
  if (!visible.length) return;
  const at = visible.findIndex((process) => process.pid === selectedPid);
  const from = at < 0 ? (delta > 0 ? -1 : visible.length) : at;
  const next = Math.min(visible.length - 1, Math.max(0, from + delta));
  selectedPid = visible[next]!.pid;
}

function endProcess(): void {
  if (selectedProcess) onkill(selectedProcess.pid);
}

function onProcessClick(event: MouseEvent): void {
  const row = (event.target as HTMLElement | null)?.closest<HTMLTableRowElement>('tr[data-pid]');
  if (!row?.dataset.pid) return;
  selectedPid = Number(row.dataset.pid);
  processTable?.focus();
}

function onProcessKeydown(event: KeyboardEvent): void {
  // A sort header's button keeps its own Enter/arrow behaviour.
  if ((event.target as HTMLElement | null)?.closest('button')) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveProcess(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveProcess(-1);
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

// ---- performance --------------------------------------------------------
const memoryTotalKb = $derived(machine.memoryMiB * 1024);
const cpuPct = $derived(machine.cpus > 0 ? Math.min(100, totals.cpu / machine.cpus) : Math.min(100, totals.cpu));
const memPct = $derived(memoryTotalKb > 0 ? Math.min(100, (totals.rssKb / memoryTotalKb) * 100) : 0);
const storageUsage = $derived(machine.storage.usage ?? 0);
const storageQuota = $derived(machine.storage.quota ?? 0);
const storagePct = $derived(storageQuota > 0 ? Math.min(100, (storageUsage / storageQuota) * 100) : 0);
const uptimeText = $derived(fmtUptime(machine.uptimeMs / 1000));
const uptimePct = $derived(Math.min(100, (machine.uptimeMs / 86_400_000) * 100));

const statusText = $derived(
  tab === 'applications'
    ? `${apps.length} ${apps.length === 1 ? 'application' : 'applications'}`
    : tab === 'processes'
      ? visible.length === rows.length
        ? `${rows.length} ${rows.length === 1 ? 'process' : 'processes'}`
        : `${visible.length} of ${rows.length} processes`
      : `Uptime ${uptimeText}`,
);

const processWord = (n: number): string => `${n} ${n === 1 ? 'process' : 'processes'}`;
</script>

{#snippet processHeader(key: ProcessSort, label: string)}
  <th
    scope="col"
    aria-sort={sortKey === key ? (sortDir === 1 ? 'ascending' : 'descending') : 'none'}
  >
    <button type="button" class="sort-button" onclick={() => sortBy(key)}>
      <span>{label}</span>
      {#if sortKey === key}<span class="sort-arrow" aria-hidden="true">{sortDir === 1 ? '▲' : '▼'}</span>{/if}
    </button>
  </th>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="task-manager"
  class:always-on-top={alwaysOnTop}
  bind:this={rootEl}
  role="application"
  aria-label="Windows Task Manager"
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
              <button type="button" class="menu-entry" role="menuitem" onclick={() => chooseMenu(refreshView)}>
                <span class="menu-check"></span>Refresh
              </button>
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
    {#each TABS as entry (entry.id)}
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
      <div class="table-scroll">
        <table
          class="xp-table apps-table"
          role="grid"
          tabindex="0"
          aria-label="Applications"
          bind:this={appTable}
          onclick={onAppClick}
          ondblclick={onAppDblClick}
          onkeydown={onAppKeydown}
        >
          <colgroup>
            <col class="col-image" />
            <col class="col-status" />
          </colgroup>
          <thead>
            <tr><th scope="col">Image name</th><th scope="col">Status</th></tr>
          </thead>
          <tbody>
            {#if apps.length}
              {#each apps as app (app.id)}
                <tr data-app-id={app.id} class:selected={selectedApp?.id === app.id}>
                  <td>
                    <span class="image-cell">
                      <span class="row-icon"><Icon name={iconFor(app.icon)} size={14} /></span>
                      <span class="row-title" title={app.title}>{app.title}</span>
                    </span>
                  </td>
                  <td>{appStatus(app)}</td>
                </tr>
              {/each}
            {:else}
              <tr class="empty"><td colspan="2">No applications are running.</td></tr>
            {/if}
          </tbody>
        </table>
      </div>
      <div class="buttons">
        <button type="button" class="xp-button" disabled={!selectedApp} onclick={endTask}>End Task</button>
        <button type="button" class="xp-button" disabled={!selectedApp} onclick={switchTo}>Switch To</button>
      </div>
    {:else if tab === 'processes'}
      {#if guest}
        <div class="filter-row">
          <label class="filter-label" for="tm-filter">Filter:</label>
          <input
            id="tm-filter"
            class="xp-input"
            type="text"
            placeholder="PID, user or command"
            bind:value={filter}
          />
          <button type="button" class="xp-button small" disabled={loading} onclick={() => void refresh()}>
            Refresh
          </button>
          {#if psError}<span class="ps-error" title={psError}>{psError}</span>{/if}
        </div>
        <div class="table-scroll">
          <table
            class="xp-table process-table"
            role="grid"
            tabindex="0"
            aria-label="Processes"
            bind:this={processTable}
            onclick={onProcessClick}
            onkeydown={onProcessKeydown}
          >
            <colgroup>
              <col class="col-pid" />
              <col class="col-user" />
              <col class="col-cpu" />
              <col class="col-mem" />
              <col class="col-rss" />
              <col class="col-command" />
            </colgroup>
            <thead>
              <tr>
                {@render processHeader('pid', 'PID')}
                {@render processHeader('user', 'User')}
                {@render processHeader('cpu', 'CPU %')}
                {@render processHeader('mem', 'Mem %')}
                {@render processHeader('rss', 'RSS')}
                {@render processHeader('command', 'Command')}
              </tr>
            </thead>
            <tbody>
              {#if visible.length}
                {#each visible as process (process.pid)}
                  <tr data-pid={process.pid} class:selected={process.pid === selectedPid}>
                    <td class="num">{process.pid}</td>
                    <td class="ellipsis" title={process.user}>{process.user}</td>
                    <td class="num">{process.cpu.toFixed(1)}</td>
                    <td class="num">{process.mem.toFixed(1)}</td>
                    <td class="num">{formatKb(process.rssKb)}</td>
                    <td class="ellipsis" title={process.command}>{process.command}</td>
                  </tr>
                {/each}
              {:else}
                <tr class="empty">
                  <td colspan="6">
                    {rows.length ? 'No processes match the filter.' : 'No processes reported.'}
                  </td>
                </tr>
              {/if}
            </tbody>
          </table>
        </div>
        <div class="process-footer">
          <span class="muted">
            {loading
              ? 'Updating…'
              : lastUpdated
                ? `Updated ${clockOf(lastUpdated)}`
                : 'Not updated yet'}
          </span>
          <button type="button" class="xp-button" disabled={!selectedProcess} onclick={endProcess}>
            End Process
          </button>
        </div>
      {:else}
        <div class="notice">
          <span class="notice-icon"><Icon name="activity" size={22} /></span>
          <div>
            <p class="notice-title">Flaxia Computers is not running</p>
            <p class="muted">Start the PC to see its Linux processes here.</p>
          </div>
        </div>
      {/if}
    {:else}
      <div class="perf">
        <section class="perf-block">
          <h3><Icon name="cpu" size={14} /> CPU Usage</h3>
          <div
            class="meter tall"
            role="meter"
            aria-label="CPU usage"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(cpuPct)}
          >
            <span class="fill cpu" style={`width: ${cpuPct.toFixed(1)}%`}></span>
          </div>
          <p class="perf-caption">
            {Math.round(cpuPct)}% · {machine.cpus} {machine.cpus === 1 ? 'CPU' : 'CPUs'}
          </p>
        </section>

        <section class="perf-block">
          <h3><Icon name="mem" size={14} /> Physical Memory</h3>
          <div
            class="meter tall"
            role="meter"
            aria-label="Memory usage"
            aria-valuemin={0}
            aria-valuemax={Math.round(memoryTotalKb)}
            aria-valuenow={Math.round(totals.rssKb)}
          >
            <span class="fill mem" style={`width: ${memPct.toFixed(1)}%`}></span>
          </div>
          <p class="perf-caption">
            {formatKb(totals.rssKb)} of {machine.memoryMiB} MiB ({Math.round(memPct)}%)
          </p>
        </section>

        <section class="perf-block">
          <h3><Icon name="disk" size={14} /> Data Disk</h3>
          <div
            class="meter tall"
            role="meter"
            aria-label="Data disk capacity"
            aria-valuemin={0}
            aria-valuemax={machine.diskBytes}
            aria-valuenow={machine.diskBytes}
          >
            <span class="fill disk" style="width: 100%"></span>
          </div>
          <p class="perf-caption">{machine.diskName || 'none'} · {fmtBytes(machine.diskBytes)}</p>
        </section>

        <section class="perf-block">
          <h3><Icon name="disk" size={14} /> Browser Storage</h3>
          {#if storageQuota > 0}
            <div
              class="meter tall"
              role="meter"
              aria-label="Browser storage"
              aria-valuemin={0}
              aria-valuemax={storageQuota}
              aria-valuenow={storageUsage}
            >
              <span class="fill storage" style={`width: ${storagePct.toFixed(1)}%`}></span>
            </div>
            <p class="perf-caption">
              {fmtBytes(storageUsage)} of {fmtBytes(storageQuota)} ({Math.round(storagePct)}%)
            </p>
          {:else}
            <div class="meter tall"><span class="fill storage" style="width: 0%"></span></div>
            <p class="perf-caption">Not reported by this browser.</p>
          {/if}
        </section>

        <section class="perf-block">
          <h3><Icon name="reboot" size={14} /> Uptime</h3>
          <div
            class="meter tall"
            role="meter"
            aria-label="Uptime"
            aria-valuemin={0}
            aria-valuemax={86_400_000}
            aria-valuenow={machine.uptimeMs}
          >
            <span class="fill uptime" style={`width: ${uptimePct.toFixed(1)}%`}></span>
          </div>
          <p class="perf-caption">{uptimeText}</p>
        </section>

        <section class="perf-block">
          <h3><Icon name="activity" size={14} /> Totals</h3>
          <dl class="perf-facts">
            <dt>Processes</dt>
            <dd>{processWord(totals.count)}</dd>
            <dt>CPU</dt>
            <dd>{Math.round(cpuPct)}%</dd>
            <dt>Memory</dt>
            <dd>{formatKb(totals.rssKb)}</dd>
          </dl>
        </section>
      </div>
    {/if}
  </div>

  <div class="status-bar">
    <span class="status-cell grow">{statusText}</span>
    <span class="status-cell">Processes: {totals.count}</span>
    <span class="status-cell">CPU Usage: {Math.round(cpuPct)}%</span>
    <span class="status-cell">Memory: {formatKb(totals.rssKb)}</span>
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
          <div class="buttons">
            <button type="button" class="xp-button" onclick={() => (aboutOpen = false)}>OK</button>
          </div>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .task-manager {
    --xp-face: #ece9d8;
    --xp-panel: #fff;
    --xp-select: #0a246a;
    --xp-border: #aca899;
    --xp-border-light: #fff;
    --xp-border-dark: #716f64;
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: var(--xp-face);
    color: #000;
    font-family: "Pixelated MS Sans Serif", Tahoma, "Segoe UI", sans-serif;
    font-size: 12px;
    line-height: 1.3;
  }

  .task-manager.always-on-top {
    z-index: 5;
  }

  /* ---- menu bar ---- */
  .menu-bar {
    display: flex;
    flex: none;
    gap: 1px;
    padding: 1px 2px;
    border-bottom: 1px solid var(--xp-border);
    background: var(--xp-face);
  }

  .tm-menu {
    position: relative;
  }

  .menu-label {
    padding: 2px 8px;
    border: 1px solid transparent;
    background: transparent;
    color: #000;
    font: inherit;
    font-size: 11px;
    cursor: default;
  }

  .menu-label:hover,
  .tm-menu.open .menu-label {
    border-color: #0a246a;
    background: var(--xp-select);
    color: #fff;
  }

  .menu-label:focus-visible {
    outline: 1px dotted #000;
    outline-offset: -3px;
  }

  .menu-popup {
    position: absolute;
    top: 100%;
    left: 0;
    z-index: 20;
    min-width: 168px;
    padding: 2px;
    border: 1px solid var(--xp-border);
    background: var(--xp-face);
    box-shadow: 2px 2px 3px rgba(0, 0, 0, 0.25);
  }

  .menu-entry {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 3px 16px 3px 4px;
    border: 0;
    background: transparent;
    color: #000;
    font: inherit;
    font-size: 11px;
    text-align: left;
    white-space: nowrap;
    cursor: default;
  }

  .menu-entry:hover,
  .menu-entry:focus-visible {
    background: var(--xp-select);
    color: #fff;
    outline: none;
  }

  .menu-check {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    flex: none;
  }

  /* ---- tabs ---- */
  .tab-strip {
    display: flex;
    flex: none;
    gap: 2px;
    padding: 4px 6px 0;
  }

  .tab {
    position: relative;
    padding: 3px 12px 4px;
    border: 1px solid var(--xp-border);
    border-bottom: none;
    border-radius: 3px 3px 0 0;
    background: linear-gradient(180deg, #f4f2e8, #d6d2c2);
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }

  .tab:hover {
    background: linear-gradient(180deg, #fff, #e4e0d0);
  }

  .tab[aria-selected="true"] {
    z-index: 1;
    margin-bottom: -1px;
    padding-bottom: 5px;
    background: var(--xp-face);
    font-weight: 700;
  }

  .tab:focus-visible {
    outline: 1px dotted #000;
    outline-offset: -3px;
  }

  /* ---- content panel ---- */
  .panel {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 6px;
    min-height: 0;
    margin: 0 6px 6px;
    padding: 6px;
    border: 1px solid var(--xp-border);
    border-top-color: var(--xp-border-light);
    background: var(--xp-face);
    overflow: hidden;
  }

  /* ---- tables ---- */
  .table-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    border: 1px solid #7f9db9;
    background: var(--xp-panel);
  }

  .xp-table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    background: var(--xp-panel);
    font-size: 11px;
    table-layout: fixed;
  }

  .xp-table:focus-visible {
    outline: 1px dotted #000;
    outline-offset: -2px;
  }

  .xp-table th {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 0;
    border-right: 1px solid var(--xp-border);
    border-bottom: 1px solid var(--xp-border);
    background: var(--xp-face);
    text-align: left;
    font-weight: 400;
    white-space: nowrap;
  }

  .xp-table th:last-child {
    border-right: 0;
  }

  .sort-button {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    padding: 2px 5px;
    border: 0;
    background: transparent;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .sort-button:hover {
    background: #d6d2c2;
  }

  .xp-table th[aria-sort="ascending"] .sort-button,
  .xp-table th[aria-sort="descending"] .sort-button {
    font-weight: 700;
  }

  .sort-arrow {
    font-size: 8px;
  }

  .xp-table td {
    height: 17px;
    padding: 1px 5px;
    border-bottom: 1px solid #f0efe0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .xp-table tbody tr:hover td {
    background: #e8eef8;
  }

  .xp-table tbody tr.selected td,
  .xp-table tbody tr.selected:hover td {
    background: var(--xp-select);
    color: #fff;
  }

  .xp-table td.num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .xp-table td.ellipsis {
    max-width: 0;
  }

  .xp-table tr.empty td {
    padding: 8px;
    color: #666;
    font-style: italic;
  }

  .apps-table .col-image {
    width: 68%;
  }

  .apps-table .col-status {
    width: 32%;
  }

  .process-table .col-pid {
    width: 56px;
  }

  .process-table .col-user {
    width: 78px;
  }

  .process-table .col-cpu,
  .process-table .col-mem {
    width: 58px;
  }

  .process-table .col-rss {
    width: 82px;
  }

  .image-cell {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }

  .row-icon {
    display: inline-flex;
    flex: none;
    color: #0a246a;
  }

  .row-title {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  /* ---- buttons and inputs ---- */
  .buttons,
  .process-footer {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }

  .process-footer {
    justify-content: space-between;
  }

  .xp-button {
    min-width: 75px;
    padding: 3px 10px;
    border: 1px solid #003c74;
    border-radius: 3px;
    background: linear-gradient(180deg, #fff 0%, #ece9d8 88%);
    box-shadow: inset 1px 1px #fff, inset -1px -1px #d0cec0;
    color: #000;
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }

  .xp-button.small {
    min-width: 0;
    padding: 2px 8px;
  }

  .xp-button:hover:not(:disabled) {
    border-color: #0a246a;
  }

  .xp-button:active:not(:disabled) {
    background: #d6d2c2;
    box-shadow: inset 1px 1px #aca899;
  }

  .xp-button:focus-visible {
    outline: 1px dotted #000;
    outline-offset: -4px;
  }

  .xp-button:disabled {
    color: #888;
    text-shadow: 1px 1px #fff;
    cursor: default;
  }

  .filter-row {
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .filter-label {
    flex: none;
    font-size: 11px;
  }

  .xp-input {
    flex: 1;
    min-width: 60px;
    height: 20px;
    padding: 2px 4px;
    border: 1px solid #7f9db9;
    background: #fff;
    font: inherit;
    font-size: 11px;
  }

  .xp-input:focus-visible {
    outline: 1px dotted #000;
    outline-offset: -2px;
  }

  .ps-error {
    flex: 1 1 120px;
    min-width: 0;
    overflow: hidden;
    color: #a00;
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .muted {
    color: #666;
  }

  .notice {
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: 340px;
    margin: auto;
    padding: 16px;
    border: 1px solid var(--xp-border);
    background: var(--xp-panel);
  }

  .notice-icon {
    display: inline-flex;
    flex: none;
    color: #0a246a;
  }

  .notice-title {
    margin: 0 0 2px;
    font-weight: 700;
  }

  .notice p {
    margin: 0;
  }

  /* ---- performance ---- */
  .perf {
    display: grid;
    flex: 1;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 8px;
    align-content: start;
    min-height: 0;
    overflow: auto;
  }

  .perf-block {
    padding: 6px 8px 8px;
    border: 1px solid var(--xp-border);
    border-top-color: var(--xp-border-light);
    background: #f4f2e8;
  }

  .perf-block h3 {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: 0 0 5px;
    font-size: 11px;
    font-weight: 700;
  }

  .meter {
    height: 14px;
    padding: 1px;
    border: 1px solid #7f9db9;
    background: #fff;
    box-shadow: inset 1px 1px #d0cec0;
    overflow: hidden;
  }

  .meter.tall {
    height: 20px;
  }

  .fill {
    display: block;
    height: 100%;
    background: linear-gradient(180deg, #3f8cf3, #0a246a);
    transition: width 0.3s ease;
  }

  .fill.cpu {
    background: linear-gradient(180deg, #7fd97f, #1f7a1f);
  }

  .fill.mem {
    background: linear-gradient(180deg, #f3c14b, #a86a00);
  }

  .fill.disk {
    background: linear-gradient(180deg, #b9a4ea, #5b3fa0);
  }

  .fill.storage {
    background: linear-gradient(180deg, #6ec6d8, #0f6675);
  }

  .fill.uptime {
    background: linear-gradient(180deg, #9ab6e8, #2a5fa0);
  }

  .perf-caption {
    margin: 4px 0 0;
    color: #333;
    font-size: 11px;
  }

  .perf-facts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 1px 10px;
    margin: 0;
    font-size: 11px;
  }

  .perf-facts dt {
    color: #555;
  }

  .perf-facts dd {
    margin: 0;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  @media (prefers-reduced-motion: reduce) {
    .fill {
      transition: none;
    }
  }

  /* ---- status bar ---- */
  .status-bar {
    display: flex;
    flex: none;
    gap: 2px;
    padding: 1px 2px 2px;
    border-top: 1px solid var(--xp-border-light);
    background: var(--xp-face);
    font-size: 11px;
  }

  .status-cell {
    padding: 1px 6px;
    border: 1px solid;
    border-color: var(--xp-border) var(--xp-border-light) var(--xp-border-light) var(--xp-border);
    white-space: nowrap;
  }

  .status-cell.grow {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* ---- about ---- */
  .about-layer {
    position: absolute;
    inset: 0;
    z-index: 30;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.15);
  }

  .about-dialog {
    width: min(300px, calc(100% - 32px));
    padding: 2px;
    border: 1px solid #0a246a;
    background: var(--xp-face);
    box-shadow: 3px 3px 8px rgba(0, 0, 0, 0.4);
  }

  .about-title {
    padding: 3px 6px;
    background: linear-gradient(180deg, #3f8cf3, #0a246a);
    color: #fff;
    font-size: 11px;
    font-weight: 700;
  }

  .about-body {
    padding: 10px;
  }

  .about-body p {
    margin: 0 0 6px;
  }

  .about-name {
    font-size: 12px;
  }
</style>
