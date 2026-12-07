<script lang="ts">
// SPDX-License-Identifier: AGPL-3.0-only
// Ported from unkernel's Launcher (web/src/components/Launcher.tsx, MIT,
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>).
// Flaxia Computers: the app launcher, XP-styled: an overlay with a search
// field and a grid of the apps, inline groups at the top level and one
// folder per other group. Typing searches every app, inside the folders too;
// a folder opens in a second layer. The arrows move the selection, Enter
// opens the selected folder or runs its app, Esc closes the menu, else the
// folder, else clears the search, else the launcher; Tab goes nowhere. A
// tile's menu (right click, Shift-F10) opens it, keeps it in the Dock or
// takes it out. The focus stays in the search field (tiles take none), and
// goes back where it was when the launcher closes.
import { onDestroy, tick } from 'svelte';
import type { App, AppIcon, Group } from '../../computers/apps/types.ts';
// biome-ignore lint/correctness/noUnusedImports: rendered in the markup
import Icon from '../../computers/shell/Icon.svelte';
// biome-ignore lint/correctness/noUnusedImports: rendered in the markup
import { keyFor, PREFIX } from '../../computers/shell/keys.ts';
import {
  // biome-ignore lint/correctness/noUnusedImports: rendered in the markup
  entryId,
  flatten,
  folderApps,
  type LauncherEntry,
  nextIndex,
  optId,
} from '../../computers/shell/launcher-model.ts';
// biome-ignore lint/correctness/noUnusedImports: rendered in the markup
import AppGlyph from './AppGlyph.svelte';

interface LauncherProps {
  open: boolean;
  groups: Group[];
  pinned: string[];
  running: (appId: string) => boolean;
  unavailable?: (app: App) => string | null;
  onlaunch: (app: App) => void;
  onpin: (appId: string) => void;
  onunpin: (appId: string) => void;
  onclose: () => void;
}

// biome-ignore lint/correctness/noUnusedVariables: pinned, onpin and onunpin are rendered in the markup
let { open, groups, pinned, running, unavailable, onlaunch, onpin, onunpin, onclose }: LauncherProps = $props();

/** Drawn (open, or still playing the close frame). */
let shown = $state(false);
/** The close frame is playing. */
let leaving = $state(false);
let query = $state('');
let sel = $state(0);
/** The selection and the status line show (always with a keyboard; on touch once something is picked). */
let hint = $state(false);
/** The open folder's group id; `layer` is the one drawn, which stays while it closes. */
let folder = $state<string | null>(null);
let layer = $state<string | null>(null);
// biome-ignore lint/correctness/noUnusedVariables: rendered in the markup
let folderLeaving = $state(false);
/** The top level's selection, back when the folder closes. */
let topSel = 0;
/** The tile menu: its app, the cell's index and where it opened (viewport px). */
let menu = $state<{ app: App; index: number; x: number; y: number } | null>(null);

let root = $state<HTMLDivElement>();
let input = $state<HTMLInputElement>();
let grid = $state<HTMLDivElement>();
let folderGrid = $state<HTMLDivElement>();

let restoreTo: HTMLElement | null = null;
let closeTimer: ReturnType<typeof setTimeout> | undefined;
let folderTimer: ReturnType<typeof setTimeout> | undefined;
let notifyClose = false;
let prevOpen = false;

const reducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const coarsePointer = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

const topCells = $derived(flatten(groups, query));
const openGroup = $derived(folder ? (groups.find((group) => group.id === folder) ?? null) : null);
const openApps = $derived(openGroup ? folderApps(openGroup, query) : []);
const cells: LauncherEntry[] = $derived(openGroup ? openApps.map((app) => ({ kind: 'app', app })) : topCells);
const index = $derived(Math.max(0, Math.min(sel, cells.length - 1)));
const current = $derived(cells[index]);
const drawnGroup = $derived(layer ? (groups.find((group) => group.id === layer) ?? null) : null);
// biome-ignore lint/correctness/noUnusedVariables: rendered in the markup
const drawnApps = $derived(drawnGroup ? folderApps(drawnGroup, query) : []);

// biome-ignore lint/correctness/noUnusedVariables: rendered in the markup
const line = $derived.by(() => {
  const cur = current;
  if (!cur) return query.trim() ? `Nothing matches “${query.trim()}”.` : '';
  if (cur.kind === 'folder') return `${cur.group.title}: ${cur.apps.map((app) => app.title).join(' · ')}`;
  const why = unavailable?.(cur.app) ?? null;
  if (why) return `${cur.app.title}: ${why}`;
  return `${cur.app.desc}${running(cur.app.id) ? ' · running: ↵ shows it' : ''}`;
});

$effect(() => {
  const value = open;
  if (value === prevOpen) return;
  prevOpen = value;
  if (value) beginOpen();
  else beginClose();
});

$effect(() => {
  if (!hint) return;
  const i = index;
  const opened = openGroup;
  void tick().then(() => {
    const list = opened ? folderGrid : grid;
    list?.querySelector<HTMLElement>(`[data-idx="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  });
});

onDestroy(() => {
  if (closeTimer) clearTimeout(closeTimer);
  if (folderTimer) clearTimeout(folderTimer);
  restoreFocus();
});

function beginOpen(): void {
  if (closeTimer) clearTimeout(closeTimer);
  if (folderTimer) clearTimeout(folderTimer);
  notifyClose = false;
  leaving = false;
  shown = true;
  menu = null;
  folder = null;
  layer = null;
  folderLeaving = false;
  query = '';
  sel = 0;
  hint = !coarsePointer();
  const active = typeof document === 'undefined' ? null : document.activeElement;
  if (active instanceof HTMLElement && active !== document.body && !root?.contains(active)) restoreTo = active;
  void tick().then(() => {
    if (!open) return;
    if (coarsePointer()) root?.focus({ preventScroll: true });
    else input?.focus({ preventScroll: true });
  });
}

function beginClose(): void {
  menu = null;
  if (!shown) {
    restoreFocus();
    if (notifyClose) {
      notifyClose = false;
      onclose();
    }
    return;
  }
  if (leaving) return;
  leaving = true;
  const ms = reducedMotion() ? 0 : 120;
  closeTimer = setTimeout(() => {
    shown = false;
    leaving = false;
    folder = null;
    layer = null;
    folderLeaving = false;
    restoreFocus();
    if (notifyClose) {
      notifyClose = false;
      onclose();
    }
  }, ms);
}

/** A close the user asked for: play the close frame, then tell the owner. */
function requestClose(): void {
  if (leaving) return;
  notifyClose = true;
  beginClose();
}

function restoreFocus(): void {
  const target = restoreTo;
  restoreTo = null;
  if (target?.isConnected) target.focus({ preventScroll: true });
}

function openFolder(group: Group): void {
  if (folderTimer) clearTimeout(folderTimer);
  topSel = index;
  folder = group.id;
  layer = group.id;
  folderLeaving = false;
  sel = 0;
  menu = null;
  hint = true;
}

function closeFolder(): void {
  if (!folder) return;
  folder = null;
  sel = Math.max(0, Math.min(topSel, topCells.length - 1));
  if (folderTimer) clearTimeout(folderTimer);
  if (reducedMotion()) {
    layer = null;
    folderLeaving = false;
    return;
  }
  folderLeaving = true;
  folderTimer = setTimeout(() => {
    layer = null;
    folderLeaving = false;
  }, 200);
}

function activate(entry: LauncherEntry | undefined): void {
  if (!entry) return;
  if (entry.kind === 'folder') {
    openFolder(entry.group);
    return;
  }
  const why = unavailable?.(entry.app) ?? null;
  if (why) {
    hint = true;
    return;
  }
  onclose();
  onlaunch(entry.app);
}

function openMenu(app: App, cellIndex: number, x: number, y: number): void {
  const width = 190;
  const height = 140;
  const maxX = typeof innerWidth === 'number' ? innerWidth : x + width;
  const maxY = typeof innerHeight === 'number' ? innerHeight : y + height;
  menu = {
    app,
    index: cellIndex,
    x: Math.max(4, Math.min(x, maxX - width - 4)),
    y: Math.max(4, Math.min(y, maxY - height - 4)),
  };
  sel = cellIndex;
  hint = true;
}

// biome-ignore lint/correctness/noUnusedVariables: called from the markup
function menuFromEvent(event: MouseEvent, app: App, cellIndex: number): void {
  event.preventDefault();
  openMenu(app, cellIndex, event.clientX, event.clientY);
}

function closeMenu(): void {
  menu = null;
  input?.focus({ preventScroll: true });
}

const activeGrid = (): HTMLDivElement | undefined => (openGroup ? folderGrid : grid);

function columnsNow(): number {
  const el = activeGrid();
  if (!el || typeof getComputedStyle !== 'function') return 1;
  const template = getComputedStyle(el).gridTemplateColumns;
  const count = template.split(' ').filter((part) => part && part !== 'none').length;
  return Math.max(1, count);
}

function cellRect(cellIndex: number): DOMRect | null {
  return activeGrid()?.querySelector<HTMLElement>(`[data-idx="${cellIndex}"]`)?.getBoundingClientRect() ?? null;
}

// biome-ignore lint/correctness/noUnusedVariables: bound in the markup
function onKeydown(event: KeyboardEvent): void {
  const count = cells.length;
  const i = index;
  if (menu) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    } else if (event.key === 'Tab') {
      event.preventDefault();
    }
    return;
  }
  const arrow = event.key.startsWith('Arrow');
  // With a modifier an arrow edits the text (select, by word), as in any field.
  if (arrow && (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)) return;

  if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
    event.preventDefault();
    const cur = current;
    if (!cur || cur.kind !== 'app') return;
    const rect = cellRect(i);
    openMenu(
      cur.app,
      i,
      rect ? rect.left + rect.width / 2 : innerWidth / 2,
      rect ? rect.top + rect.height / 2 : innerHeight / 2,
    );
    return;
  }

  switch (event.key) {
    case 'ArrowLeft':
    case 'ArrowRight':
    case 'ArrowUp':
    case 'ArrowDown':
      if (!count) return;
      event.preventDefault();
      hint = true;
      sel = nextIndex(i, event.key, columnsNow(), count);
      return;
    case 'Enter':
      if (event.isComposing) return; // an input method's Enter commits its text
      event.preventDefault();
      activate(current);
      return;
    case 'Escape':
      event.preventDefault();
      event.stopPropagation();
      if (folder) closeFolder();
      else if (query) {
        query = '';
        sel = 0;
      } else requestClose();
      return;
    case 'Tab':
      event.preventDefault(); // nothing else here takes the focus, and the page under it must not
      return;
  }
}

// biome-ignore lint/correctness/noUnusedVariables: called from the markup
function onQuery(value: string): void {
  query = value;
  sel = 0;
}

/** A tile's face: the app's gradient, or the launcher's blue. */
// biome-ignore lint/correctness/noUnusedVariables: called from the markup
function face(app: App): string {
  const [from, to] = app.colors ?? ['#5b9bd5', '#245edb'];
  return `linear-gradient(135deg, ${from}, ${to})`;
}

/** A folder's cards fan out behind its front one, left and right. */
// biome-ignore lint/correctness/noUnusedVariables: called from the markup
function fan(i: number): string {
  if (i === 0) return 'none';
  const side = i % 2 === 1 ? -1 : 1;
  return `translateX(${side * (12 + i * 5)}%) rotate(${side * (10 + i * 4)}deg) scale(${1 - i * 0.06})`;
}

// biome-ignore lint/correctness/noUnusedVariables: rendered in the markup
const glyph = (app: App): string | AppIcon => (app.icon ? app.icon : app.title.slice(0, 1).toUpperCase());
</script>

{#snippet appTile(app: App, idx: number)}
  {@const why = unavailable?.(app) ?? null}
  {@const active = hint && idx === index}
  <button
    id={optId(app)}
    data-idx={idx}
    type="button"
    role="option"
    aria-selected={active}
    aria-disabled={why ? 'true' : undefined}
    tabindex="-1"
    title={why ? `${app.title}: ${why}` : app.title}
    class="launcher-tile"
    class:active
    class:dim={!!why}
    onmousedown={(event) => event.preventDefault()}
    onmouseenter={() => {
      sel = idx;
      hint = true;
    }}
    onclick={() => activate({ kind: 'app', app })}
    oncontextmenu={(event) => menuFromEvent(event, app, idx)}
  >
    <span class="launcher-face" style:background-image={face(app)}>
      <AppGlyph icon={glyph(app)} size={48} />
    </span>
    <span class="launcher-label">{app.title}</span>
    <span class="launcher-dot" class:on={running(app.id)} aria-hidden="true"></span>
  </button>
{/snippet}

{#snippet folderTile(entry: Extract<LauncherEntry, { kind: 'folder' }>, idx: number)}
  {@const active = hint && idx === index}
  {@const off = entry.apps.length > 0 && entry.apps.every((app) => !!unavailable?.(app))}
  <button
    id={optId(entry.group)}
    data-idx={idx}
    data-folder={entry.group.id}
    type="button"
    role="option"
    aria-selected={active}
    tabindex="-1"
    title={`${entry.group.title}: ${entry.group.desc ?? entry.apps.map((app) => app.title).join(', ')}`}
    class="launcher-tile launcher-folder"
    class:active
    class:dim={off}
    onmousedown={(event) => event.preventDefault()}
    onmouseenter={() => {
      sel = idx;
      hint = true;
    }}
    onclick={() => activate(entry)}
    oncontextmenu={(event) => {
      event.preventDefault();
      sel = idx;
      hint = true;
    }}
  >
    <span class="launcher-face launcher-folder-face">
      {#each entry.apps.slice(0, 3) as app, i (app.id)}
        <span
          class="launcher-folder-card"
          style="z-index: {3 - i}; transform: {fan(i)}; background-image: {face(app)};"
        >
          <AppGlyph icon={glyph(app)} size={26} />
        </span>
      {/each}
    </span>
    <span class="launcher-label">{entry.group.title}</span>
    <span class="launcher-dot" class:on={entry.apps.some((app) => running(app.id))} aria-hidden="true"></span>
  </button>
{/snippet}

{#if shown}
  <div
    bind:this={root}
    class="launcher-overlay"
    class:closing={leaving}
    role="dialog"
    aria-modal="true"
    aria-label="Apps"
    tabindex="-1"
    onkeydown={onKeydown}
    onpointerdown={(event) => {
      const target = event.target as HTMLElement | null;
      if (target === event.currentTarget || target?.dataset?.backdrop) requestClose();
    }}
  >
    <div class="launcher-search">
      <span class="launcher-search-icon"><Icon name="search" size={15} /></span>
      <input
        bind:this={input}
        type="search"
        value={query}
        placeholder="Search"
        aria-label="Search the apps"
        aria-controls={openGroup ? 'launcher-folder-grid' : 'launcher-grid'}
        aria-activedescendant={hint && current ? entryId(current) : undefined}
        autocomplete="off"
        spellcheck="false"
        oninput={(event) => onQuery(event.currentTarget.value)}
      />
      {#if query}
        <button
          type="button"
          class="launcher-search-clear"
          aria-label="Clear the search"
          onclick={() => {
            query = '';
            sel = 0;
            input?.focus({ preventScroll: true });
          }}
        >
          <Icon name="close" size={11} />
        </button>
      {/if}
    </div>

    <div class="launcher-scroll" data-backdrop="1">
      <div id="launcher-grid" bind:this={grid} class="launcher-grid" role="listbox" aria-label="Apps" data-backdrop="1">
        {#each topCells as entry, idx (entryId(entry))}
          {#if entry.kind === 'folder'}
            {@render folderTile(entry, idx)}
          {:else}
            {@render appTile(entry.app, idx)}
          {/if}
        {/each}
      </div>
      {#if !topCells.length}
        <p class="launcher-empty">Nothing matches “{query.trim()}”.</p>
      {/if}
    </div>

    <p class="launcher-status" aria-live="polite">
      <span class="launcher-line">{line}</span>
      <span class="launcher-keys">
        <kbd>↵</kbd> open · <kbd>↑↓←→</kbd> select · <kbd>Esc</kbd>
        {folder ? 'goes back' : query ? 'clears the search' : 'closes'} · <kbd>{PREFIX}</kbd> then <kbd>{keyFor('launcher')}</kbd> opens this
      </span>
    </p>

    {#if drawnGroup}
      <div
        class="launcher-folder-layer"
        class:leaving={folderLeaving}
        role="dialog"
        aria-modal="true"
        aria-label={drawnGroup.title}
        tabindex="-1"
        onpointerdown={(event) => {
          if (event.target === event.currentTarget) closeFolder();
        }}
      >
        <div class="launcher-folder-panel">
          <div class="launcher-folder-head">
            <button
              type="button"
              class="launcher-folder-back"
              aria-label="Back"
              onclick={closeFolder}
              onmousedown={(event) => event.preventDefault()}
            >
              <span class="launcher-back-icon"><Icon name="chevron" size={12} /></span>
            </button>
            <span class="launcher-folder-glyph">
              <AppGlyph icon={drawnGroup.icon ?? drawnGroup.title.slice(0, 1).toUpperCase()} size={16} />
            </span>
            <h2>{drawnGroup.title}</h2>
          </div>
          <div
            id="launcher-folder-grid"
            bind:this={folderGrid}
            class="launcher-folder-grid"
            role="listbox"
            aria-label={drawnGroup.title}
          >
            {#each drawnApps as app, idx (app.id)}
              {@render appTile(app, idx)}
            {/each}
            {#if !drawnApps.length}
              <p class="launcher-folder-empty">Nothing matches “{query.trim()}”.</p>
            {/if}
          </div>
        </div>
      </div>
    {/if}

    {#if menu}
      <button
        type="button"
        class="launcher-menu-backdrop"
        tabindex="-1"
        aria-label="Close the menu"
        onclick={() => closeMenu()}
      ></button>
      <div class="launcher-menu" role="menu" aria-label={menu.app.title} style:left="{menu.x}px" style:top="{menu.y}px">
        <div class="launcher-menu-head" role="presentation">{menu.app.title}</div>
        <button
          type="button"
          role="menuitem"
          class="launcher-menu-item"
          disabled={!!unavailable?.(menu.app)}
          onclick={() => {
            const app = menu?.app;
            closeMenu();
            if (app) activate({ kind: 'app', app });
          }}>Open</button
        >
        <div class="launcher-menu-sep" role="separator"></div>
        {#if pinned.includes(menu.app.id)}
          <button
            type="button"
            role="menuitem"
            class="launcher-menu-item"
            onclick={() => {
              const id = menu?.app.id;
              closeMenu();
              if (id) onunpin(id);
            }}>Remove from Dock</button
          >
        {:else}
          <button
            type="button"
            role="menuitem"
            class="launcher-menu-item"
            onclick={() => {
              const id = menu?.app.id;
              closeMenu();
              if (id) onpin(id);
            }}>Keep in Dock</button
          >
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .launcher-overlay {
    position: fixed;
    inset: 0;
    z-index: 90;
    display: flex;
    flex-direction: column;
    align-items: center;
    overflow: hidden;
    padding: 24px 16px 10px;
    color: #fff;
    font-family: "Pixelated MS Sans Serif", Tahoma, sans-serif;
    user-select: none;
    outline: none;
    background:
      radial-gradient(120% 80% at 50% 0%, rgba(84, 151, 230, 0.45), transparent 60%),
      linear-gradient(180deg, rgba(19, 61, 133, 0.93), rgba(9, 36, 84, 0.95));
    backdrop-filter: blur(3px);
    animation: launcher-in 170ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
  }

  /* The XP.css button chrome (bevel, min size, press) stays off the launcher's own controls. */
  .launcher-overlay button {
    min-width: 0;
    min-height: 0;
    box-shadow: none;
    font-family: inherit;
  }

  .launcher-overlay button:not(:disabled):active {
    box-shadow: none;
  }

  .launcher-overlay.closing {
    pointer-events: none;
    animation: launcher-out 120ms cubic-bezier(0.4, 0, 1, 1) both;
  }

  .launcher-search {
    position: relative;
    z-index: 96;
    display: flex;
    flex: none;
    align-items: center;
    width: min(420px, 100%);
    margin-bottom: 14px;
  }

  .launcher-search input {
    width: 100%;
    height: 30px;
    padding: 0 28px 0 30px;
    border: 1px solid #7f9db9;
    border-radius: 2px;
    background: #fff;
    color: #000;
    font: inherit;
    font-size: 13px;
    box-shadow: inset 1px 1px 0 rgba(0, 0, 0, 0.18);
    outline: none;
  }

  .launcher-search input:focus {
    border-color: #316ac5;
    box-shadow: inset 1px 1px 0 rgba(0, 0, 0, 0.18), 0 0 0 1px rgba(49, 106, 197, 0.35);
  }

  .launcher-search input::-webkit-search-cancel-button {
    display: none;
  }

  .launcher-search-icon {
    position: absolute;
    left: 9px;
    display: inline-flex;
    color: #4a6a92;
    pointer-events: none;
  }

  .launcher-search-clear {
    position: absolute;
    right: 5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 19px;
    height: 19px;
    padding: 0;
    border: 0;
    background: transparent;
    color: #40597a;
    cursor: pointer;
  }

  .launcher-search-clear:hover {
    color: #000;
  }

  .launcher-scroll {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    width: 100%;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .launcher-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
    gap: 10px 6px;
    align-content: start;
    width: min(720px, 100%);
    padding: 12px 8px 20px;
  }

  .launcher-tile {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    min-width: 0;
    padding: 6px 4px 4px;
    border: 1px solid transparent;
    border-radius: 2px;
    background: transparent;
    color: #fff;
    font: inherit;
    text-shadow: 1px 1px 2px rgba(0, 0, 0, 0.7);
    cursor: pointer;
  }

  .launcher-tile.active {
    border-color: rgba(255, 255, 255, 0.4);
    background: rgba(255, 255, 255, 0.16);
  }

  .launcher-tile.dim {
    opacity: 0.62;
  }

  .launcher-tile.dim .launcher-face {
    filter: grayscale(1);
    opacity: 0.7;
  }

  .launcher-face {
    position: relative;
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    flex: none;
    border: 1px solid rgba(255, 255, 255, 0.55);
    border-radius: 3px;
    color: #fff;
    box-shadow:
      inset 1px 1px 0 rgba(255, 255, 255, 0.6),
      inset -1px -1px 0 rgba(0, 0, 64, 0.35),
      1px 2px 5px rgba(0, 0, 0, 0.4);
  }

  .launcher-folder-face {
    background: transparent;
    border: 0;
    box-shadow: none;
  }

  .launcher-folder-card {
    position: absolute;
    bottom: 9px;
    left: 11px;
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border: 1px solid rgba(255, 255, 255, 0.5);
    border-radius: 3px;
    color: #fff;
    box-shadow:
      0 2px 6px rgba(0, 0, 0, 0.5),
      inset 1px 1px 0 rgba(255, 255, 255, 0.45);
    transform-origin: 50% 100%;
    transition: transform 160ms ease-out;
  }

  .launcher-tile:hover .launcher-folder-card,
  .launcher-tile.active .launcher-folder-card {
    filter: brightness(1.12);
  }

  .launcher-label {
    max-width: 100%;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 11px;
  }

  .launcher-dot {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: transparent;
  }

  .launcher-dot.on {
    background: #9cf39c;
    box-shadow: 0 0 3px rgba(80, 220, 80, 0.9);
  }

  .launcher-empty {
    margin: 8px 0;
    color: rgba(255, 255, 255, 0.75);
    font-size: 12px;
  }

  .launcher-status {
    position: relative;
    z-index: 96;
    display: flex;
    flex: none;
    flex-direction: column;
    gap: 3px;
    align-items: center;
    width: min(720px, 100%);
    min-height: 42px;
    margin: 0;
    padding: 4px 8px 0;
    font-size: 11px;
    text-align: center;
  }

  .launcher-line {
    max-width: 100%;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: rgba(255, 255, 255, 0.82);
  }

  .launcher-keys {
    color: rgba(255, 255, 255, 0.55);
    font-size: 10px;
  }

  .launcher-keys kbd {
    display: inline-block;
    min-width: 12px;
    padding: 0 3px;
    border: 1px solid rgba(255, 255, 255, 0.35);
    border-radius: 2px;
    background: rgba(0, 0, 0, 0.16);
    font: inherit;
    font-size: 10px;
    text-align: center;
  }

  .launcher-folder-layer {
    position: fixed;
    inset: 0;
    z-index: 95;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: rgba(9, 36, 84, 0.55);
    backdrop-filter: blur(2px);
    animation: launcher-folder-in 200ms ease-out both;
  }

  .launcher-folder-layer.leaving {
    pointer-events: none;
    animation: launcher-folder-out 200ms ease-in both;
  }

  .launcher-folder-panel {
    display: flex;
    flex-direction: column;
    width: min(560px, 100%);
    max-height: min(70vh, 520px);
    border: 1px solid #0831d9;
    background: #ece9d8;
    color: #000;
    box-shadow: 2px 3px 14px rgba(0, 0, 0, 0.5);
    animation: launcher-panel-in 260ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
  }

  .launcher-folder-head {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    min-height: 30px;
    padding: 4px 7px;
    background: linear-gradient(180deg, #0997ff 0%, #0053ee 12%, #0050ee 52%, #0066ff 90%, #0066ff 100%);
    color: #fff;
    font-weight: 700;
    text-shadow: 1px 1px 1px #0a2a6b;
  }

  .launcher-folder-head h2 {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 13px;
  }

  .launcher-folder-back {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, 0.6);
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.18);
    color: #fff;
    cursor: pointer;
  }

  .launcher-folder-back:hover {
    background: rgba(255, 255, 255, 0.32);
  }

  .launcher-back-icon {
    display: inline-flex;
    transform: rotate(180deg);
  }

  .launcher-folder-glyph {
    display: inline-flex;
    flex: none;
    color: #fff;
  }

  .launcher-folder-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
    gap: 8px 4px;
    align-content: start;
    min-height: 0;
    padding: 10px;
    overflow-y: auto;
  }

  .launcher-folder-grid .launcher-tile {
    color: #000;
    text-shadow: none;
  }

  .launcher-folder-grid .launcher-tile.active {
    border-color: #316ac5;
    background: #316ac5;
    color: #fff;
  }

  .launcher-folder-empty {
    grid-column: 1 / -1;
    margin: 8px 0;
    color: #555;
    font-size: 12px;
    text-align: center;
  }

  .launcher-menu-backdrop {
    position: fixed;
    inset: 0;
    z-index: 100;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: default;
  }

  .launcher-menu {
    position: fixed;
    z-index: 101;
    min-width: 170px;
    max-width: 220px;
    padding: 2px;
    border: 1px solid #8a8a8a;
    background: #fff;
    color: #000;
    font-size: 12px;
    box-shadow: 2px 2px 6px rgba(0, 0, 0, 0.45);
  }

  .launcher-menu-head {
    padding: 4px 8px;
    border-bottom: 1px solid #d4d0c8;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-weight: 700;
  }

  .launcher-menu-item {
    display: block;
    width: 100%;
    padding: 5px 18px;
    border: 0;
    background: transparent;
    color: #000;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .launcher-menu-item:hover:not(:disabled),
  .launcher-menu-item:focus {
    background: #316ac5;
    color: #fff;
    outline: none;
  }

  .launcher-menu-item:disabled {
    color: #999;
    cursor: default;
  }

  .launcher-menu-sep {
    height: 1px;
    margin: 2px 4px;
    background: #d4d0c8;
  }

  @keyframes launcher-in {
    from {
      opacity: 0;
      transform: scale(0.97);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  @keyframes launcher-out {
    to {
      opacity: 0;
      transform: scale(0.97);
    }
  }

  @keyframes launcher-folder-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  @keyframes launcher-folder-out {
    to {
      opacity: 0;
    }
  }

  @keyframes launcher-panel-in {
    from {
      opacity: 0.5;
      transform: translateY(8px) scale(0.92);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .launcher-overlay,
    .launcher-overlay.closing,
    .launcher-folder-layer,
    .launcher-folder-layer.leaving,
    .launcher-folder-panel {
      animation: none !important;
    }

    .launcher-folder-card {
      transition: none;
    }
  }
</style>
