<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedImports: used in the Svelte markup
// biome-ignore-all lint/correctness/noUnusedVariables: used in the Svelte markup
// Flaxia Computers: the XP taskbar, with unkernel's Dock behaviour in its
// middle. The start button, the tray and the clock keep the Windows XP look;
// between them sits a centered pill of tiles (the launcher, the pinned apps,
// a separator, then one tile per open window) that magnifies under a mouse,
// labels its hovered tile, and opens an XP popup menu on a window tile.
// While a maximized window is shown (and auto-hide is on) the whole bar
// slides out of view; a bottom edge strip brings it back. It slides by a
// transform only: its 34px stay in the layout, so the guest's display never
// resizes under it.
import { onDestroy, onMount, tick } from 'svelte';
import Icon from '../../computers/shell/Icon.svelte';
import { COMPUTERS_ICONS, type ComputersIconName } from '../../computers/shell/icons.ts';
import { attachMagnify } from '../../computers/shell/magnify.ts';
import {
  dotFor,
  HIDE_DELAY,
  hideDelay,
  labelFor,
  nextMenuIndex,
  revealDelay,
  trayState,
} from '../../computers/shell/taskbar-ui.ts';
import type { TaskbarEntry } from '../../computers/shell/window-model.ts';
import BootIndicator from './BootIndicator.svelte';

interface TaskbarProps {
  items: TaskbarEntry[];
  pinned: { id: string; title: string; icon: ComputersIconName; running: boolean; active: boolean }[];
  startOpen: boolean;
  started: boolean;
  booting: boolean;
  bootProgress: number | null;
  bootMessage: string;
  bootError?: boolean;
  sound: { state?: string; playing: boolean };
  network: boolean;
  clock: string;
  /** Hide while a maximized window is shown. */
  autoHide: boolean;
  /** One is. */
  maximized: boolean;
  onstart: () => void;
  onlauncher: () => void;
  onlaunch: (id: string) => void;
  onactivate: (item: TaskbarEntry) => void;
  onminimize: (item: TaskbarEntry) => void;
  onclose: (item: TaskbarEntry) => void;
  onrestore: (item: TaskbarEntry) => void;
  onmaximize: (item: TaskbarEntry) => void;
  ontile: (item: TaskbarEntry, zone: 'left' | 'right') => void;
  ontray: (id: 'logs' | 'sound' | 'network' | 'power') => void;
}

let {
  items,
  pinned,
  startOpen,
  started,
  booting,
  bootProgress,
  bootMessage,
  bootError = false,
  sound,
  network,
  clock,
  autoHide,
  maximized,
  onstart,
  onlauncher,
  onlaunch,
  onactivate,
  onminimize,
  onclose,
  onrestore,
  onmaximize,
  ontile,
  ontray,
}: TaskbarProps = $props();

// ---- the tray ----
const tray = $derived(trayState({ booting, bootError, soundState: sound.state, soundPlaying: sound.playing }));

// A window's icon is a free-form name (an app id): draw a known one, else the desktop.
const iconFor = (name: string): ComputersIconName =>
  name in COMPUTERS_ICONS ? (name as ComputersIconName) : 'desktop';

// ---- magnification (magnify.ts): a fine pointer without reduced motion ----
let fine = $state(true);
let reduced = $state(false);
onMount(() => {
  const pointer = matchMedia('(hover: hover) and (pointer: fine)');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const update = () => {
    fine = pointer.matches;
    reduced = motion.matches;
  };
  update();
  pointer.addEventListener('change', update);
  motion.addEventListener('change', update);
  return () => {
    pointer.removeEventListener('change', update);
    motion.removeEventListener('change', update);
  };
});

let navEl = $state<HTMLElement | null>(null);
$effect(() => {
  if (!navEl) return;
  return attachMagnify(navEl, { enabled: () => fine && !reduced });
});

// ---- the tiles' one hover label ----
let rootEl = $state<HTMLElement | null>(null);
let hover = $state<{ title: string; x: number } | null>(null);
function showLabel(e: PointerEvent, title: string): void {
  // Mouse only: a tap or a pen leaves no label.
  if (e.pointerType !== 'mouse' || !rootEl) {
    hover = null;
    return;
  }
  const tile = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const root = rootEl.getBoundingClientRect();
  const x = Math.min(Math.max(tile.left - root.left + tile.width / 2, 36), Math.max(36, root.width - 36));
  if (hover && hover.title === title && Math.abs(hover.x - x) < 0.5) return;
  hover = { title, x };
}
const hideLabel = (): void => {
  hover = null;
};

// ---- a window tile's popup menu ----
let menu = $state<{ item: TaskbarEntry; left: number } | null>(null);
let menuEl = $state<HTMLElement | null>(null);
let menuButton: HTMLElement | null = null;
const MENU_WIDTH = 172;

function openMenu(item: TaskbarEntry, button: HTMLElement): void {
  const root = rootEl?.getBoundingClientRect();
  const r = button.getBoundingClientRect();
  const left = Math.max(2, Math.min(r.left - (root?.left ?? 0), (root?.width ?? window.innerWidth) - MENU_WIDTH - 2));
  menuButton = button;
  menu = { item, left };
  void tick().then(() => menuEl?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }));
}

function closeMenu(restoreFocus = false): void {
  const back = menuButton;
  menu = null;
  menuButton = null;
  if (restoreFocus) back?.focus({ preventScroll: true });
}

function pick(action: (item: TaskbarEntry) => void): void {
  const item = menu?.item;
  closeMenu(false);
  if (item) action(item);
}

function menuKey(e: KeyboardEvent): void {
  const buttons = [...(menuEl?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  if (buttons.length === 0) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    buttons[nextMenuIndex(at, e.key === 'ArrowDown' ? 1 : -1, buttons.length)]?.focus();
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    (e.key === 'Home' ? buttons[0] : buttons[buttons.length - 1])?.focus();
  } else if (e.key === 'Tab') {
    closeMenu(false);
  }
}

// Escape or a press outside closes it; Escape gives the focus back to its tile.
$effect(() => {
  if (!menu) return;
  const down = (e: PointerEvent) => {
    if (e.target instanceof Node && menuEl?.contains(e.target)) return;
    closeMenu(false);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    closeMenu(true);
  };
  document.addEventListener('pointerdown', down, true);
  document.addEventListener('keydown', key, true);
  return () => {
    document.removeEventListener('pointerdown', down, true);
    document.removeEventListener('keydown', key, true);
  };
});

// A window tile: its menu on a right click, Shift+F10 or the ContextMenu key.
function contextMenu(e: MouseEvent, item: TaskbarEntry): void {
  e.preventDefault();
  hideLabel();
  openMenu(item, e.currentTarget as HTMLElement);
}
function tileKey(e: KeyboardEvent, item: TaskbarEntry): void {
  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
    e.preventDefault();
    openMenu(item, e.currentTarget as HTMLElement);
  }
}
// A click on a window tile: show (and focus) it, or minimize the focused one.
function clickItem(item: TaskbarEntry): void {
  if (item.minimized || !item.active) onactivate(item);
  else onminimize(item);
}

// ---- auto-hide (reveal from the bottom edge, hide when the pointer leaves) ----
let shown = $state(false);
let ring = $state(false);
let over = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function later(on: boolean, ms: number): void {
  clearTimeout(timer);
  if (ms > 0)
    timer = setTimeout(() => {
      shown = on;
    }, ms);
  else shown = on;
}
function barEnter(): void {
  over = true;
  later(true, 0);
}
function barLeave(e: PointerEvent): void {
  over = false;
  later(false, hideDelay(e.pointerType));
}
function edgeEnter(e: PointerEvent): void {
  if (e.pointerType === 'mouse' && e.buttons) return;
  over = true;
  later(true, revealDelay(e.pointerType));
}
function edgeLeave(e: PointerEvent): void {
  over = false;
  later(false, hideDelay(e.pointerType));
}
function focusIn(e: FocusEvent): void {
  const t = e.target;
  if (!(t instanceof Element)) return;
  try {
    if (t.matches(':focus-visible')) ring = true;
  } catch {
    // An old engine without :focus-visible: no ring to hold it for.
  }
}
function focusOut(e: FocusEvent): void {
  if (!(e.relatedTarget instanceof Node) || !rootEl?.contains(e.relatedTarget)) ring = false;
}
// A menu or the keyboard's focus holds it shown; letting go with the pointer elsewhere hides it.
$effect(() => {
  const hold = menu !== null || ring;
  if (hold) {
    clearTimeout(timer);
    shown = true;
  } else if (!over) later(false, HIDE_DELAY);
});
onDestroy(() => clearTimeout(timer));

const hidden = $derived(autoHide && maximized && !shown && !menu && !ring);
</script>

{#if autoHide}
  <!-- The 4px strip at the page's bottom edge: a mouse rests on it, a touch or pen taps it. -->
  <div
    class="taskbar-edge"
    class:active={hidden}
    aria-hidden="true"
    onpointerenter={edgeEnter}
    onpointerleave={edgeLeave}
  ></div>
{/if}

<footer
  class="computers-taskbar xp-taskbar"
  class:hidden
  data-hidden={hidden || undefined}
  aria-label="Taskbar"
  bind:this={rootEl}
  onpointerenter={barEnter}
  onpointerleave={barLeave}
  onfocusin={focusIn}
  onfocusout={focusOut}
>
  {#if hover}
    <div class="taskbar-label" aria-hidden="true" style:transform="translateX({hover.x}px) translateX(-50%)">
      {hover.title}
    </div>
  {/if}

  <button
    type="button"
    class="taskbar-start xp-start"
    class:pressed={startOpen}
    aria-label="Start"
    aria-haspopup="menu"
    aria-expanded={startOpen}
    title="Start"
    disabled={!started}
    onclick={onstart}
  >
    <span class="taskbar-start-flag"><Icon name="monitor" size={15} /></span>
    <span>start</span>
  </button>

  <div class="taskbar-dock-slot">
    <nav class="taskbar-dock" bind:this={navEl} aria-label="Applications">
      <button
        type="button"
        class="dock-tile taskbar-launcher"
        aria-label="Apps"
        title="Apps"
        onclick={onlauncher}
        onpointerenter={(e) => showLabel(e, 'Apps')}
        onpointermove={(e) => showLabel(e, 'Apps')}
        onpointerleave={hideLabel}
        onpointerdown={hideLabel}
      >
        <Icon name="grid" size={15} />
      </button>

      {#each pinned as p (p.id)}
        <button
          type="button"
          class="dock-tile taskbar-pin"
          class:active={p.active}
          aria-label={p.title}
          aria-pressed={p.active}
          title={p.title}
          onclick={() => onlaunch(p.id)}
          onpointerenter={(e) => showLabel(e, p.title)}
          onpointermove={(e) => showLabel(e, p.title)}
          onpointerleave={hideLabel}
          onpointerdown={hideLabel}
        >
          <Icon name={p.icon} size={15} />
          {#if p.running}
            <span class="taskbar-dot" data-dot={p.active ? 'active' : 'running'} aria-hidden="true"></span>
          {/if}
        </button>
      {/each}

      <span class="taskbar-sep" aria-hidden="true"></span>

      <div class="taskbar-apps" data-magnify-strip data-window-count={items.length}>
        {#each items as item (item.id)}
          <button
            type="button"
            class="dock-tile taskbar-app"
            class:active={item.active}
            class:minimized={item.minimized}
            data-task-id={item.id}
            title={item.title}
            aria-label={labelFor(item)}
            aria-pressed={item.active}
            onclick={() => clickItem(item)}
            oncontextmenu={(e) => contextMenu(e, item)}
            onkeydown={(e) => tileKey(e, item)}
            onpointerenter={(e) => showLabel(e, labelFor(item))}
            onpointermove={(e) => showLabel(e, labelFor(item))}
            onpointerleave={hideLabel}
            onpointerdown={hideLabel}
          >
            <Icon name={iconFor(item.icon)} size={15} />
            <span class="taskbar-app-title">{item.title}</span>
            <span class="taskbar-dot" data-dot={dotFor(item)} aria-hidden="true"></span>
          </button>
        {/each}
      </div>
    </nav>
  </div>

  <div class="taskbar-tray" role="group" aria-label="System tray">
    {#if tray.boot}
      <span class="taskbar-boot">
        <BootIndicator progress={bootProgress} message={bootMessage} error={bootError} size={12} />
      </span>
    {/if}
    <button
      type="button"
      class="tray-btn"
      aria-label="Logs"
      title="Logs"
      onclick={() => ontray('logs')}
    ><Icon name="terminal" size={13} /></button>
    <button
      type="button"
      class="tray-btn"
      aria-label="Sound"
      title="Sound"
      aria-pressed={sound.playing}
      disabled={tray.speakerDisabled}
      onclick={() => ontray('sound')}
    ><Icon name="speaker" size={13} opts={{ waves: tray.speakerWaves }} /></button>
    <button
      type="button"
      class="tray-btn"
      aria-label={network ? 'Network: connected' : 'Network: offline'}
      title={network ? 'Network' : 'Network (off)'}
      onclick={() => ontray('network')}
    ><Icon name="net" size={13} opts={{ off: !network }} /></button>
    <button
      type="button"
      class="tray-btn"
      aria-label="Power"
      title="Power"
      onclick={() => ontray('power')}
    ><Icon name="lock" size={13} /></button>
    <span class="taskbar-clock">{clock}</span>
  </div>

  {#if menu}
    <div
      class="taskbar-menu"
      role="menu"
      aria-label={menu.item.title}
      bind:this={menuEl}
      style:left="{menu.left}px"
      onkeydown={menuKey}
    >
      <button type="button" role="menuitem" onclick={() => pick(onrestore)}>Restore</button>
      <button type="button" role="menuitem" onclick={() => pick(onminimize)}>Minimize</button>
      <button type="button" role="menuitem" onclick={() => pick(onmaximize)}>Maximize</button>
      <button type="button" role="menuitem" onclick={() => pick((item) => ontile(item, 'left'))}>Tile Left</button>
      <button type="button" role="menuitem" onclick={() => pick((item) => ontile(item, 'right'))}>Tile Right</button>
      <div class="taskbar-menu-sep" role="separator"></div>
      <button type="button" role="menuitem" onclick={() => pick(onclose)}>Close Window</button>
    </div>
  {/if}
</footer>

<style>
  .computers-taskbar {
    position: relative;
    z-index: 40;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 34px;
    flex: 0 0 34px;
    padding: 2px 4px;
    background: linear-gradient(180deg, #245edb 0%, #3f8cf3 12%, #245edb 100%);
    color: #fff;
    font-family: "Pixelated MS Sans Serif", Tahoma, sans-serif;
    font-size: 11px;
    user-select: none;
    /* Only a transform: the bar keeps its 34px in the layout while it hides. */
    transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
    will-change: transform;
  }

  .computers-taskbar.hidden {
    transform: translateY(100%);
  }

  .taskbar-edge {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 45;
    height: 0;
    transition: height 0.1s;
  }

  .taskbar-edge.active {
    height: 4px;
  }

  /* ---- start ---- */
  .taskbar-start {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: none;
    height: 28px;
    padding: 0 12px 0 7px;
    border: 1px solid #1c4a9c;
    border-radius: 0 10px 10px 0;
    background: linear-gradient(180deg, #63b34b 0%, #3c9228 90%);
    color: #fff;
    font: inherit;
    font-size: 13px;
    font-weight: 700;
    font-style: italic;
    text-shadow: 1px 1px 1px #15460c;
    cursor: pointer;
  }

  .taskbar-start:hover:not(:disabled) {
    filter: brightness(1.08);
  }

  .taskbar-start.pressed {
    background: linear-gradient(180deg, #3c9228 0%, #63b34b 100%);
  }

  .taskbar-start:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .taskbar-start-flag {
    display: inline-flex;
  }

  /* ---- the dock's pill ---- */
  .taskbar-dock-slot {
    display: flex;
    flex: 1 1 auto;
    justify-content: center;
    min-width: 0;
  }

  .taskbar-dock {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 30px;
    max-width: 100%;
    padding: 2px 7px;
    font: inherit;
  }

  /* The glass, widened by the magnification's growth each side (--grow-l/--grow-r). */
  .taskbar-dock::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(-1 * var(--grow-l, 0px));
    right: calc(-1 * var(--grow-r, 0px));
    border-radius: 9px;
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.24), rgba(255, 255, 255, 0.08));
    box-shadow: inset 0 1px rgba(255, 255, 255, 0.35), 0 1px 2px rgba(0, 0, 0, 0.25);
    pointer-events: none;
  }

  /* Every tile takes its place in the row (--mx) and grows from its bottom edge (--m). */
  .dock-tile {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 28px;
    height: 27px;
    padding: 0;
    border: 1px solid rgba(23, 59, 122, 0.8);
    border-radius: 5px;
    background: linear-gradient(180deg, #4c92f0 0%, #2f6fd6 55%, #2457b5 100%);
    color: #fff;
    font: inherit;
    cursor: pointer;
    transform-origin: bottom center;
    transform: translateX(var(--mx, 0px)) scale(var(--m, 1));
    transition: transform 0.14s ease-out, background 0.12s;
  }

  .dock-tile:hover {
    background: linear-gradient(180deg, #63a6ff 0%, #3a7de6 55%, #2b63c8 100%);
  }

  .dock-tile.active,
  .dock-tile[aria-pressed="true"] {
    border-style: inset;
    background: linear-gradient(180deg, #1d4fa8 0%, #245fbe 55%, #173e8a 100%);
  }

  .taskbar-app {
    width: 30px;
  }

  .taskbar-app.minimized {
    opacity: 0.78;
  }

  .taskbar-sep {
    flex: none;
    width: 1px;
    height: 21px;
    margin: 0 2px 3px;
    background: linear-gradient(180deg, transparent, rgba(255, 255, 255, 0.55), transparent);
    transform: translateX(var(--mx, 0px));
  }

  .taskbar-apps {
    display: flex;
    align-items: flex-end;
    gap: 3px;
    min-width: 0;
  }

  .taskbar-dot {
    position: absolute;
    left: 50%;
    bottom: 1px;
    width: 4px;
    height: 4px;
    margin-left: -2px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 0 1px rgba(0, 0, 0, 0.6);
    pointer-events: none;
  }

  .taskbar-dot[data-dot="running"] {
    opacity: 0.7;
  }

  .taskbar-dot[data-dot="active"] {
    opacity: 1;
  }

  .taskbar-dot[data-dot="minimized"] {
    opacity: 0.4;
  }

  /* The one hover label, over the hovered tile. */
  .taskbar-label {
    position: absolute;
    bottom: calc(100% + 5px);
    left: 0;
    z-index: 50;
    max-width: 240px;
    padding: 2px 6px;
    border: 1px solid #000;
    border-radius: 2px;
    background: #ffffe1;
    color: #000;
    font-size: 11px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
  }

  @media (hover: none) {
    .taskbar-label {
      display: none;
    }
  }

  /* ---- the tray ---- */
  .taskbar-tray {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    height: 28px;
    padding: 0 8px;
    border-left: 1px solid rgba(255, 255, 255, 0.35);
    background: linear-gradient(180deg, #25a3e8 0%, #1595dc 100%);
  }

  .taskbar-boot {
    display: inline-flex;
    align-items: center;
    max-width: 200px;
    overflow: hidden;
  }

  .tray-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 2px;
    border: 0;
    border-radius: 2px;
    background: transparent;
    color: #fff;
    cursor: pointer;
  }

  .tray-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.22);
  }

  .tray-btn:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .taskbar-clock {
    min-width: 48px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  /* The window tile's XP popup menu, above the bar. */
  .taskbar-menu {
    position: absolute;
    bottom: calc(100% + 2px);
    z-index: 60;
    min-width: 172px;
    padding: 2px;
    border: 1px solid #aca899;
    background: #fff;
    color: #000;
    box-shadow: 2px 2px 3px rgba(0, 0, 0, 0.35);
    font-family: Tahoma, sans-serif;
    font-size: 11px;
  }

  .taskbar-menu button[role="menuitem"] {
    display: block;
    width: 100%;
    padding: 4px 24px 4px 8px;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .taskbar-menu button[role="menuitem"]:hover,
  .taskbar-menu button[role="menuitem"]:focus-visible {
    background: #316ac5;
    color: #fff;
    outline: none;
  }

  .taskbar-menu-sep {
    height: 1px;
    margin: 3px 1px;
    background: #aca899;
  }

  /* ---- focus ---- */
  .dock-tile:focus-visible,
  .tray-btn:focus-visible,
  .taskbar-start:focus-visible {
    outline: 2px solid #fff;
    outline-offset: -2px;
  }

  .taskbar-menu button[role="menuitem"]:focus-visible {
    outline: 1px dotted #fff;
    outline-offset: -3px;
  }

  /* Off-screen to a reader, on screen to the browser test that reads a tile's text. */
  .taskbar-app-title {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .computers-taskbar,
    .dock-tile,
    .taskbar-edge {
      transition: none;
    }
  }
</style>
