<script lang="ts">
// The XP Task Manager's Applications tab: one row per open window (the
// page's own windows and the guest's Wayland windows), with End Task and
// Switch To acting on the selection. Status is always Running: nothing here
// can detect a hung window, so XP's "Not responding" is never invented.
import Icon from '../../computers/shell/Icon.svelte';
import { COMPUTERS_ICONS, type ComputersIconName } from '../../computers/shell/icons.ts';
import { type AppRow, appStatus } from '../../computers/shell/task-manager.ts';

interface Props {
  apps: AppRow[];
  onendtask: (id: string) => void;
  onswitchto: (id: string) => void;
}

let { apps, onendtask, onswitchto }: Props = $props();

let selectedId = $state<string | null>(null);
let table = $state<HTMLTableElement>();

const selected = $derived(apps.find((app) => app.id === selectedId) ?? null);

const iconFor = (name: string): ComputersIconName =>
  Object.hasOwn(COMPUTERS_ICONS, name) ? (name as ComputersIconName) : 'display';

function move(delta: number): void {
  if (!apps.length) return;
  const at = Math.max(
    0,
    apps.findIndex((app) => app.id === selected?.id),
  );
  const next = Math.min(apps.length - 1, Math.max(0, at + delta));
  selectedId = apps[next]!.id;
}

function endTask(): void {
  if (!selected) return;
  // XP keeps a selection after the task goes: move to the next row (or the
  // previous one when the last row was ended). The fallback is read before
  // the parent removes the row.
  const at = apps.findIndex((app) => app.id === selected?.id);
  const next = apps[at + 1]?.id ?? apps[at - 1]?.id ?? null;
  onendtask(selected.id);
  selectedId = next;
}

function switchTo(): void {
  if (selected) onswitchto(selected.id);
}

function appIdAt(event: MouseEvent): string | null {
  const row = (event.target as HTMLElement | null)?.closest<HTMLTableRowElement>('tr[data-app-id]');
  return row?.dataset.appId ?? null;
}

function onClick(event: MouseEvent): void {
  const id = appIdAt(event);
  if (!id) return;
  selectedId = id;
  table?.focus();
}

function onDblClick(event: MouseEvent): void {
  const id = appIdAt(event);
  if (!id) return;
  selectedId = id;
  onswitchto(id);
}

function onKeydown(event: KeyboardEvent): void {
  if ((event.target as HTMLElement | null)?.closest('button')) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    move(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    move(-1);
  } else if (event.key === 'Home') {
    event.preventDefault();
    selectedId = apps[0]?.id ?? null;
  } else if (event.key === 'End') {
    event.preventDefault();
    selectedId = apps.at(-1)?.id ?? null;
  } else if (event.key === 'Enter') {
    event.preventDefault();
    switchTo();
  }
}
</script>

<div class="tm-tab-body">
  <div class="tm-table-scroll">
    <table
      class="tm-table tm-apps-table"
      role="grid"
      tabindex="0"
      aria-label="Applications"
      bind:this={table}
      onclick={onClick}
      ondblclick={onDblClick}
      onkeydown={onKeydown}
    >
      <colgroup>
        <col class="tm-col-image" />
        <col class="tm-col-status" />
      </colgroup>
      <thead>
        <tr><th scope="col">Task</th><th scope="col">Status</th></tr>
      </thead>
      <tbody>
        {#if apps.length}
          {#each apps as app (app.id)}
            <tr data-app-id={app.id} class:selected={selected?.id === app.id}>
              <td>
                <span class="tm-image-cell">
                  <span class="tm-row-icon"><Icon name={iconFor(app.icon)} size={14} /></span>
                  <span class="tm-row-title" title={app.title}>{app.title}</span>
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
  <div class="tm-buttons">
    <button type="button" class="xp-button" disabled={!selected} onclick={endTask}>End Task</button>
    <button type="button" class="xp-button" disabled={!selected} onclick={switchTo}>Switch To</button>
  </div>
</div>
