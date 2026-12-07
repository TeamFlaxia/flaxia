<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedImports: used in the Svelte markup
// biome-ignore-all lint/correctness/noUnusedVariables: used in the Svelte markup
// Flaxia Computers: the Windows XP Start menu, with the same apps the
// launcher lists (unkernel's app registry). It closes on outside click,
// Escape, or a pick.
import type { App } from '../../computers/apps/types.ts';
import Icon from '../../computers/shell/Icon.svelte';
import AppGlyph from './AppGlyph.svelte';

interface Props {
  open: boolean;
  username: string;
  pinned: App[];
  running: (appId: string) => boolean;
  started: boolean;
  onlaunch: (app: App) => void;
  onallapps: () => void;
  onsettings: () => void;
  onpoweroff: () => void;
  onreset: () => void;
  onclose: () => void;
}
let { open, username, pinned, running, started, onlaunch, onallapps, onsettings, onpoweroff, onreset, onclose }: Props =
  $props();
</script>

{#if open}
  <button type="button" class="start-backdrop" aria-label="Close" onclick={onclose}></button>
  <div class="xp-start-menu window" role="menu" aria-label="Start menu">
    <div class="xp-start-head">
      <span class="xp-start-avatar" aria-hidden="true"><Icon name="mark" size={28} /></span>
      <span>{username}</span>
    </div>
    <div class="xp-start-columns">
      <div class="xp-start-left">
        {#each pinned as app (app.id)}
          <button type="button" class="start-menu-item" role="menuitem" onclick={() => onlaunch(app)} disabled={!started}>
            <span class="start-menu-icon"><AppGlyph icon={app.icon} size={22} /></span>
            <span class="start-menu-title">{app.title}</span>
            {#if running(app.id)}<span class="start-running" aria-label="running"></span>{/if}
          </button>
        {/each}
        <div class="xp-start-sep"></div>
        <button type="button" class="start-menu-item" role="menuitem" onclick={onallapps} disabled={!started}>
          <span class="start-menu-icon"><Icon name="grid" size={20} /></span>
          <span class="start-menu-title">All Programs</span>
          <span class="start-menu-chevron" aria-hidden="true"><Icon name="chevron" size={12} /></span>
        </button>
      </div>
      <div class="xp-start-right">
        <button type="button" class="start-menu-item start-menu-side" role="menuitem" onclick={onsettings} disabled={!started}>
          <Icon name="sys" size={18} /><span>Settings</span>
        </button>
        <button type="button" class="start-menu-item start-menu-side" role="menuitem" onclick={onallapps} disabled={!started}>
          <Icon name="desktop" size={18} /><span>Programs</span>
        </button>
        <div class="xp-start-sep"></div>
        <p class="xp-start-note">Flaxia Computers<br /><span>Debian 13 · unkernel</span></p>
      </div>
    </div>
    <div class="xp-start-footer">
      <button type="button" onclick={onpoweroff} disabled={!started}><Icon name="power" size={15} /> Power off</button>
      <button type="button" onclick={onreset}><Icon name="reboot" size={15} /> Reset</button>
    </div>
  </div>
{/if}

<style>
  .start-backdrop {
    position: fixed;
    inset: 0;
    z-index: 25;
    border: 0;
    background: transparent;
    cursor: default;
  }

  .xp-start-menu {
    position: fixed;
    left: 2px;
    bottom: 36px;
    z-index: 30;
    width: 380px;
    padding: 3px;
    background: #fff;
    box-shadow: 2px 3px 12px rgba(0, 0, 0, 0.4);
    animation: start-in 0.14s cubic-bezier(0.2, 0.8, 0.2, 1);
  }

  @keyframes start-in {
    from {
      opacity: 0;
      transform: translateY(6px) scale(0.98);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .xp-start-menu {
      animation: none;
    }
  }

  .xp-start-head {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 54px;
    padding: 0 14px;
    border-radius: 8px 8px 0 0;
    background: linear-gradient(180deg, #2c6fcb 0%, #1a478e 100%);
    color: #fff;
    font-size: 15px;
    font-weight: 700;
    text-shadow: 1px 1px 2px #000;
  }

  .xp-start-avatar {
    display: inline-flex;
    padding: 2px;
    border: 2px solid rgba(255, 255, 255, 0.7);
    border-radius: 4px;
    background: #000;
  }

  .xp-start-columns {
    display: flex;
    min-height: 180px;
  }

  .xp-start-left {
    width: 58%;
    padding: 8px 6px;
    background: #fff;
  }

  .xp-start-right {
    flex: 1;
    padding: 8px 6px;
    background: linear-gradient(160deg, #d8e8ff 0%, #2058ae 100%);
    color: #fff;
    font-size: 11px;
  }

  .start-menu-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 6px 8px;
    border: 0;
    background: transparent;
    color: #000;
    font: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }

  .start-menu-item:hover:not(:disabled),
  .start-menu-item:focus-visible {
    background: #316ac5;
    color: #fff;
    outline: none;
  }

  .start-menu-item:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .start-menu-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    flex: none;
    color: #1a478e;
  }

  .start-menu-item:hover .start-menu-icon {
    color: #fff;
  }

  .start-menu-title {
    flex: 1;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .start-menu-chevron {
    display: inline-flex;
  }

  .start-running {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #3c9228;
  }

  .start-menu-side {
    color: #fff;
    font-weight: 700;
  }

  .start-menu-side:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.22);
  }

  .xp-start-sep {
    height: 1px;
    margin: 6px 4px;
    background: #b8b8b8;
  }

  .xp-start-right .xp-start-sep {
    background: rgba(255, 255, 255, 0.35);
  }

  .xp-start-note {
    margin: 10px 8px;
    font-size: 11px;
    line-height: 1.5;
  }

  .xp-start-note span {
    opacity: 0.8;
  }

  .xp-start-footer {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    padding: 6px 10px;
    background: linear-gradient(180deg, #3b7ad9 0%, #1a478e 100%);
  }

  .xp-start-footer button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: 1px solid rgba(255, 255, 255, 0.45);
    border-radius: 3px;
    padding: 3px 8px;
    background: transparent;
    color: #fff;
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }

  .xp-start-footer button:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.18);
  }
</style>
