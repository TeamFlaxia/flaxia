<script lang="ts">
// Flaxia Computers: an XP window frame around one of the page's windows.
//
// The behaviour is ported from unkernel's window manager (web/src/wm.ts +
// wmfx.ts + wmsnap.ts): open/close/minimize/restore effects, maximize FLIP,
// edge snapping with a preview, dragging and resizing. The look stays
// XP.css (title bar, controls, status bar).
import { type Snippet, tick } from 'svelte';
import { animateFlip, boxOf, clientOf, playEffect } from '../../computers/shell/effects.ts';
import Icon from '../../computers/shell/Icon.svelte';
import { clampRect, type PageWindowId, type PageWindows } from '../../computers/shell/page-windows.svelte.ts';
import { type Rect, type Size, tileRect, type Zone, zoneAt } from '../../computers/shell/snap.ts';

interface Props {
  id: PageWindowId;
  windows: PageWindows;
  area: () => Size;
  getTileRect: (id: PageWindowId) => DOMRect | null;
  /** The animations preference; false makes every change instant. */
  motion?: boolean;
  children: Snippet;
  footer?: Snippet;
}
let { id, windows, area, getTileRect, motion = true, children, footer }: Props = $props();

const win = $derived(windows.get(id));

let el = $state<HTMLElement>();
let shown = $state(win.open);
let hidden = $state(win.minimized);
let prevOpen = win.open;
let prevMin = win.minimized;
let prevRect: Rect = { ...win.rect };
let prevMax = win.maximized;
let prevZone: Zone | null = win.zone;
let snapPreview = $state<Zone | null>(null);
let previewBox = $state<Rect | null>(null);

const rectOf = (r: DOMRect): Rect => ({ x: r.left, y: r.top, w: r.width, h: r.height });
const stageRect = (): DOMRect | null => (el?.offsetParent as HTMLElement | null)?.getBoundingClientRect() ?? null;
const tileRectOf = (): Rect | null => {
  const t = getTileRect(id);
  return t ? rectOf(t) : null;
};

// ---- open / close (wmfx open 170ms, close 140ms) -------------------------
$effect(() => {
  const open = win.open;
  if (open === prevOpen) return;
  prevOpen = open;
  if (open) {
    shown = true;
    hidden = win.minimized;
    void tick().then(() => {
      if (el && motion && win.open && !win.minimized) playEffect(el, 'open');
    });
  } else {
    const anim = el && motion ? playEffect(el, 'close') : null;
    if (anim)
      void anim.finished
        .then(() => {
          if (!win.open) shown = false;
        })
        .catch(() => {});
    else shown = false;
  }
});

// ---- minimize / restore (300ms / 280ms, genie into the taskbar tile) -----
$effect(() => {
  const min = win.minimized;
  if (min === prevMin) return;
  prevMin = min;
  if (min) {
    const anim = el && motion ? playEffect(el, 'minimize', { tile: tileRectOf() }) : null;
    if (anim)
      void anim.finished
        .then(() => {
          if (win.minimized) hidden = true;
        })
        .catch(() => {});
    else hidden = true;
  } else {
    hidden = false;
    void tick().then(() => {
      if (el && motion && !win.minimized) playEffect(el, 'restore', { tile: tileRectOf() });
    });
  }
});

// ---- maximize / snap: a FLIP from where the box was ----------------------
$effect(() => {
  const rect = { ...win.rect };
  const max = win.maximized;
  const zone = win.zone;
  const changed = max !== prevMax || zone !== prevZone;
  if (changed && el) {
    const from = clientOf(el, prevRect);
    void tick().then(() => {
      if (el && motion) animateFlip(el, from);
    });
  }
  prevRect = rect;
  prevMax = max;
  prevZone = zone;
});

// ---- drag and resize ---------------------------------------------------
interface Drag {
  pointer: number;
  x: number;
  y: number;
  rect: Rect;
  kind: 'move' | 'resize';
  dir: string;
}
let drag = $state<Drag | null>(null);

const MIN = { w: 260, h: 150 };

function focus(): void {
  windows.focus(id);
}

function startMove(e: PointerEvent): void {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement;
  if (target.closest('button, input, select, textarea, a, .window-body, .status-bar')) return;
  focus();
  const rect = windows.detachForDrag(id, area());
  drag = { pointer: e.pointerId, x: e.clientX, y: e.clientY, rect, kind: 'move', dir: '' };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  e.preventDefault();
}

function startResize(e: PointerEvent, dir: string): void {
  if (e.button !== 0) return;
  focus();
  drag = { pointer: e.pointerId, x: e.clientX, y: e.clientY, rect: { ...win.rect }, kind: 'resize', dir };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  e.preventDefault();
  e.stopPropagation();
}

function onMove(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.pointer) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  const a = area();
  const r0 = drag.rect;
  let rect: Rect;
  if (drag.kind === 'move') {
    rect = clampRect({ ...r0, x: r0.x + dx, y: r0.y + dy }, a);
    drag.rect = { ...r0, x: rect.x, y: rect.y };
    drag.x = e.clientX;
    drag.y = e.clientY;
    // unkernel's zoneAt: the pointer near an edge, in workspace px.
    const stage = stageRect();
    const p = { x: e.clientX - (stage?.left ?? 0), y: e.clientY - (stage?.top ?? 0) };
    snapPreview = zoneAt(p, a, 0);
  } else {
    const d = drag.dir;
    let { x, y, w, h } = r0;
    if (d.includes('e')) w = Math.max(MIN.w, r0.w + dx);
    if (d.includes('s')) h = Math.max(MIN.h, r0.h + dy);
    if (d.includes('w')) {
      w = Math.max(MIN.w, r0.w - dx);
      x = r0.x + (r0.w - w);
    }
    if (d.includes('n')) {
      h = Math.max(MIN.h, r0.h - dy);
      y = r0.y + (r0.h - h);
    }
    rect = clampRect({ x, y, w, h }, a, MIN.w, MIN.h);
  }
  windows.setRect(id, rect);
}

function onUp(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.pointer) return;
  const zone = drag.kind === 'move' ? snapPreview : null;
  drag = null;
  snapPreview = null;
  previewBox = null;
  if (zone) {
    const stage = stageRect();
    const tile = zone === 'max' ? { x: 0, y: 0, w: area().w, h: area().h } : tileRect(zone, area());
    previewBox = { x: tile.x + (stage?.left ?? 0), y: tile.y + (stage?.top ?? 0), w: tile.w, h: tile.h };
    windows.snap(id, zone, area());
  }
}

// The snap preview follows the zone, in the stage's client px.
$effect(() => {
  const zone = snapPreview;
  if (!zone) {
    previewBox = null;
    return;
  }
  const stage = stageRect();
  const tile = zone === 'max' ? { x: 0, y: 0, w: area().w, h: area().h } : tileRect(zone, area());
  previewBox = { x: tile.x + (stage?.left ?? 0), y: tile.y + (stage?.top ?? 0), w: tile.w, h: tile.h };
});

function toggleMax(): void {
  if (!el) return;
  const from = boxOf(el);
  windows.toggleMax(id, area());
  if (!motion) return;
  void tick().then(() => {
    if (!el) return;
    const now = boxOf(el);
    if (now.w && now.h) animateFlip(el, from);
  });
}

function onTitleDblClick(e: MouseEvent): void {
  if ((e.target as HTMLElement).closest('button')) return;
  toggleMax();
}

const EDGES = [
  ['n', 'xp-resize-n'],
  ['s', 'xp-resize-s'],
  ['e', 'xp-resize-e'],
  ['w', 'xp-resize-w'],
  ['ne', 'xp-resize-ne'],
  ['nw', 'xp-resize-nw'],
  ['se', 'xp-resize-se'],
  ['sw', 'xp-resize-sw'],
] as const;
</script>

{#if shown}
  <article
    bind:this={el}
    class="window xp-window xp-shell-window"
    class:xp-window-focused={win.focused}
    class:xp-window-hidden={hidden}
    data-page-window={id}
    style:left="{win.rect.x}px"
    style:top="{win.rect.y}px"
    style:width="{win.rect.w}px"
    style:height="{win.rect.h}px"
    style:z-index={win.z}
    style:display={hidden ? 'none' : undefined}
    aria-label={win.title}
    onpointerdown={focus}
  >
    <div class="title-bar xp-title" onpointerdown={startMove} onpointermove={onMove} onpointerup={onUp} onpointercancel={onUp} ondblclick={onTitleDblClick}>
      <div class="title-bar-text">
        <Icon name={win.icon} size={13} />
        <span>{win.title}</span>
      </div>
      <div class="title-bar-controls">
        <button type="button" aria-label="Minimize" onclick={() => windows.minimize(id)}></button>
        <button type="button" aria-label="Maximize" onclick={toggleMax}></button>
        <button type="button" aria-label="Close" onclick={() => windows.close(id)}></button>
      </div>
    </div>
    <div class="window-body xp-body">
      {@render children()}
    </div>
    {#if footer}
      <div class="status-bar xp-status-bar">
        {@render footer()}
      </div>
    {/if}
    {#each EDGES as [dir, cls] (dir)}
      <span class="xp-resize {cls}" onpointerdown={(e) => startResize(e, dir)} onpointermove={onMove} onpointerup={onUp} onpointercancel={onUp}></span>
    {/each}
  </article>
{/if}

{#if previewBox}
  <div
    class="xp-snap-preview"
    style:left="{previewBox.x}px"
    style:top="{previewBox.y}px"
    style:width="{previewBox.w}px"
    style:height="{previewBox.h}px"
    aria-hidden="true"
  ></div>
{/if}

<style>
  .xp-shell-window {
    position: absolute;
    display: flex;
    flex-direction: column;
    min-width: 260px;
    min-height: 150px;
    padding: 3px;
    overflow: hidden;
    box-shadow: 2px 3px 12px rgba(0, 0, 0, 0.35);
    will-change: transform, opacity;
  }

  .xp-shell-window.xp-window-focused {
    z-index: 1;
    box-shadow: 3px 4px 16px rgba(0, 0, 0, 0.45);
  }

  .xp-title {
    flex: none;
    cursor: default;
    user-select: none;
  }

  .title-bar-text {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }

  .title-bar-text span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .xp-body {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
    margin: 0;
    padding: 3px;
    overflow: hidden;
  }

  .xp-status-bar {
    flex: none;
  }

  /* The eight resize edges: 5px bands outside the body. */
  .xp-resize {
    position: absolute;
    z-index: 2;
    touch-action: none;
  }
  .xp-resize-n,
  .xp-resize-s {
    left: 6px;
    right: 6px;
    height: 5px;
    cursor: ns-resize;
  }
  .xp-resize-n {
    top: -2px;
  }
  .xp-resize-s {
    bottom: -2px;
  }
  .xp-resize-e,
  .xp-resize-w {
    top: 6px;
    bottom: 6px;
    width: 5px;
    cursor: ew-resize;
  }
  .xp-resize-e {
    right: -2px;
  }
  .xp-resize-w {
    left: -2px;
  }
  .xp-resize-ne,
  .xp-resize-nw,
  .xp-resize-se,
  .xp-resize-sw {
    width: 10px;
    height: 10px;
  }
  .xp-resize-ne {
    top: -2px;
    right: -2px;
    cursor: nesw-resize;
  }
  .xp-resize-nw {
    top: -2px;
    left: -2px;
    cursor: nwse-resize;
  }
  .xp-resize-se {
    bottom: -2px;
    right: -2px;
    cursor: nwse-resize;
  }
  .xp-resize-sw {
    bottom: -2px;
    left: -2px;
    cursor: nesw-resize;
  }

  .xp-snap-preview {
    position: fixed;
    z-index: 60;
    border: 2px solid #2a5fd0;
    background: rgba(90, 150, 235, 0.28);
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.55);
    pointer-events: none;
    transition:
      left 0.08s ease-out,
      top 0.08s ease-out,
      width 0.08s ease-out,
      height 0.08s ease-out;
  }
</style>
