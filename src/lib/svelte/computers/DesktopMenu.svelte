<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedImports: used in the Svelte markup
// biome-ignore-all lint/correctness/noUnusedVariables: used in the Svelte markup
// Flaxia Computers: the desktop's right-click menu, XP-style, with the
// actions unkernel's desktop menu offers (DesktopMenu.tsx): open a
// terminal, the settings, change the wallpaper, refresh, about.
import { onMount } from 'svelte';
import Icon from '../../computers/shell/Icon.svelte';
import type { ComputersIconName } from '../../computers/shell/icons.ts';

interface Props {
  x: number;
  y: number;
  onclose: () => void;
  onterminal: () => void;
  onsettings: () => void;
  onwallpaper: () => void;
  onrefresh: () => void;
  onabout: () => void;
}
let { x, y, onclose, onterminal, onsettings, onwallpaper, onrefresh, onabout }: Props = $props();

let el = $state<HTMLDivElement>();

interface Item {
  id: string;
  label: string;
  icon: ComputersIconName;
  run: () => void;
  separator?: boolean;
}
const items: Item[] = [
  { id: 'terminal', label: 'Open Terminal', icon: 'terminal', run: onterminal },
  { id: 'settings', label: 'Display Properties…', icon: 'display', run: onsettings },
  { id: 'wallpaper', label: 'Next wallpaper', icon: 'wallpaper', run: onwallpaper, separator: true },
  { id: 'refresh', label: 'Refresh', icon: 'reboot', run: onrefresh },
  { id: 'about', label: 'About Flaxia Computers', icon: 'triangle', run: onabout },
];

onMount(() => {
  el?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onclose();
    }
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
});

// Keep the menu on screen.
const left = Math.min(x, (globalThis.innerWidth ?? 1024) - 200);
const top = Math.min(y, (globalThis.innerHeight ?? 768) - 210);

function pick(item: Item): void {
  onclose();
  item.run();
}
</script>

<button type="button" class="desktop-menu-backdrop" aria-label="Close menu" onclick={onclose} oncontextmenu={(e) => { e.preventDefault(); onclose(); }}></button>
<div
  bind:this={el}
  class="desktop-menu window"
  role="menu"
  aria-label="Desktop menu"
  style:left="{Math.max(0, left)}px"
  style:top="{Math.max(0, top)}px"
>
  {#each items as item (item.id)}
    {#if item.separator}<div class="desktop-menu-sep"></div>{/if}
    <button type="button" class="desktop-menu-item" role="menuitem" onclick={() => pick(item)}>
      <Icon name={item.icon} size={16} />
      <span>{item.label}</span>
    </button>
  {/each}
</div>

<style>
  .desktop-menu-backdrop {
    position: fixed;
    inset: 0;
    z-index: 40;
    border: 0;
    background: transparent;
    cursor: default;
  }

  .desktop-menu {
    position: fixed;
    z-index: 41;
    min-width: 190px;
    padding: 2px;
    background: #fff;
    border: 1px solid #aca899;
    box-shadow: 2px 2px 4px rgba(0, 0, 0, 0.35);
    animation: menu-in 0.1s ease-out;
  }

  @keyframes menu-in {
    from {
      opacity: 0;
      transform: translateY(-2px);
    }
  }

  .desktop-menu-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 5px 22px 5px 8px;
    border: 0;
    background: transparent;
    color: #000;
    font: inherit;
    font-size: 11px;
    text-align: left;
    white-space: nowrap;
    cursor: default;
  }

  .desktop-menu-item:hover,
  .desktop-menu-item:focus-visible {
    background: #316ac5;
    color: #fff;
    outline: none;
  }

  .desktop-menu-sep {
    height: 1px;
    margin: 3px 2px;
    background: #d6d2c2;
  }
</style>
