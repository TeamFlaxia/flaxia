<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedImports: used in the Svelte markup
// biome-ignore-all lint/correctness/noUnusedVariables: used in the Svelte markup
// Flaxia Computers: the Windows XP Start menu, with the whole app catalog
// under All Programs (unkernel's app registry, grouped in folders). It closes
// on outside click, Escape, or a pick.
import type { App, Group } from '../../computers/apps/types.ts';
import Icon from '../../computers/shell/Icon.svelte';
import AppGlyph from './AppGlyph.svelte';

interface Props {
  open: boolean;
  /** Which page of the menu: the main one, or All Programs. */
  view: 'main' | 'programs';
  username: string;
  pinned: App[];
  groups: Group[];
  running: (appId: string) => boolean;
  started: boolean;
  onlaunch: (app: App) => void;
  onview: (view: 'main' | 'programs') => void;
  onsettings: () => void;
  ontaskmanager: () => void;
  onpoweroff: () => void;
  onreset: () => void;
  onclose: () => void;
}
let {
  open,
  view,
  username,
  pinned,
  groups,
  running,
  started,
  onlaunch,
  onview,
  onsettings,
  ontaskmanager,
  onpoweroff,
  onreset,
  onclose,
}: Props = $props();

let query = $state('');

/** An app matches the All Programs search by title, id or description. */
function matches(app: App, q: string): boolean {
  const query = q.trim().toLowerCase();
  if (!query) return true;
  return `${app.title} ${app.id} ${app.desc}`.toLowerCase().includes(query);
}

/** The groups with their listed (not hidden) apps, filtered by the search. */
const programGroups = $derived(
  groups
    .map((group) => ({ ...group, apps: group.apps.filter((app) => !app.hidden && matches(app, query)) }))
    .filter((group) => group.apps.length > 0),
);

const totalPrograms = $derived(programGroups.reduce((n, group) => n + group.apps.length, 0));
</script>

{#if open}
  <button type="button" class="start-backdrop" aria-label="Close" onclick={onclose}></button>
  <div class="xp-start-menu window" class:programs={view === 'programs'} role="menu" aria-label="Start menu">
    <div class="xp-start-head">
      <span class="xp-start-avatar" aria-hidden="true"><Icon name="mark" size={28} /></span>
      <span class="xp-start-user">{username}</span>
      {#if view === 'programs'}
        <button type="button" class="xp-start-back" onclick={() => onview('main')}>
          <span class="xp-back-arrow" aria-hidden="true"><Icon name="chevron" size={11} /></span>
          Back
        </button>
      {/if}
    </div>

    {#if view === 'main'}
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
          <button type="button" class="start-menu-item" role="menuitem" onclick={() => onview('programs')} disabled={!started}>
            <span class="start-menu-icon"><Icon name="grid" size={20} /></span>
            <span class="start-menu-title">All Programs</span>
            <span class="start-menu-chevron" aria-hidden="true"><Icon name="chevron" size={12} /></span>
          </button>
          <button type="button" class="start-menu-item" role="menuitem" onclick={ontaskmanager}>
            <span class="start-menu-icon"><Icon name="activity" size={20} /></span>
            <span class="start-menu-title">Task Manager</span>
            <span class="start-menu-chevron" aria-hidden="true">Ctrl+Shift+Esc</span>
          </button>
        </div>
        <div class="xp-start-right">
          <button type="button" class="start-menu-item start-menu-side" role="menuitem" onclick={onsettings} disabled={!started}>
            <Icon name="sys" size={18} /><span>Settings</span>
          </button>
          <button type="button" class="start-menu-item start-menu-side" role="menuitem" onclick={() => onview('programs')} disabled={!started}>
            <Icon name="desktop" size={18} /><span>Programs</span>
          </button>
          <div class="xp-start-sep"></div>
          <p class="xp-start-note">Flaxia Computers<br /><span>Debian 13 · unkernel</span></p>
        </div>
      </div>
    {:else}
      <div class="xp-programs">
        <div class="xp-programs-search">
          <span aria-hidden="true"><Icon name="search" size={13} /></span>
          <input
            type="search"
            placeholder="Search programs"
            aria-label="Search programs"
            bind:value={query}
            onkeydown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onclose();
              }
            }}
          />
          <span class="xp-programs-count" aria-live="polite">{totalPrograms} apps</span>
        </div>
        <div class="xp-programs-list">
          {#each programGroups as group (group.id)}
            <section class="xp-programs-group" aria-label={group.title}>
              <h3 class="xp-programs-head">
                <span class="xp-programs-head-icon"><AppGlyph icon={group.icon} size={16} /></span>
                {group.title}
              </h3>
              {#each group.apps as app (app.id)}
                <button type="button" class="start-menu-item" role="menuitem" onclick={() => onlaunch(app)} disabled={!started}>
                  <span class="start-menu-icon"><AppGlyph icon={app.icon} size={20} /></span>
                  <span class="start-menu-title">{app.title}</span>
                  {#if running(app.id)}<span class="start-running" aria-label="running"></span>{/if}
                </button>
              {/each}
            </section>
          {:else}
            <p class="xp-programs-empty">Nothing matches “{query.trim()}”.</p>
          {/each}
        </div>
      </div>
    {/if}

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
    display: flex;
    flex-direction: column;
    width: 380px;
    max-height: calc(100vh - 48px);
    padding: 3px;
    background: #fff;
    box-shadow: 2px 3px 12px rgba(0, 0, 0, 0.4);
    animation: start-in 0.14s cubic-bezier(0.2, 0.8, 0.2, 1);
  }

  .xp-start-menu.programs {
    width: 440px;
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
    flex: none;
    height: 54px;
    padding: 0 10px 0 14px;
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

  .xp-start-user {
    flex: 1;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .xp-start-back {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    padding: 2px 8px 2px 4px;
    border: 1px solid rgba(255, 255, 255, 0.5);
    border-radius: 3px;
    background: rgba(255, 255, 255, 0.12);
    color: #fff;
    font: inherit;
    font-size: 11px;
    font-weight: 400;
    cursor: pointer;
  }

  .xp-start-back:hover {
    background: rgba(255, 255, 255, 0.24);
  }

  .xp-back-arrow {
    display: inline-flex;
    transform: rotate(180deg);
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
    /* XP's darker column: white text stays readable all the way up. */
    background: linear-gradient(160deg, #2c6fcb 0%, #0a246a 100%);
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
    color: #888;
    font-size: 10px;
  }

  .start-menu-item:hover .start-menu-chevron {
    color: #fff;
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

  /* ---- All Programs ---- */
  .xp-programs {
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: #fff;
  }

  .xp-programs-search {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    padding: 5px 7px;
    border-bottom: 1px solid #aca899;
    background: #ece9d8;
    color: #000;
  }

  .xp-programs-search input {
    flex: 1;
    min-width: 0;
    padding: 2px 4px;
    border: 1px solid #7f9db9;
    background: #fff;
    color: #000;
    font: inherit;
    font-size: 11px;
  }

  .xp-programs-count {
    flex: none;
    color: #555;
    font-size: 10px;
  }

  .xp-programs-list {
    flex: 1;
    min-height: 0;
    max-height: min(430px, calc(100vh - 190px));
    overflow: auto;
    padding: 4px 4px 6px;
  }

  .xp-programs-group {
    padding: 2px 0 4px;
  }

  .xp-programs-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 4px 6px 2px;
    padding-bottom: 2px;
    border-bottom: 1px solid #d6d2c2;
    color: #1a478e;
    font-size: 11px;
    font-weight: 700;
  }

  .xp-programs-head-icon {
    display: inline-flex;
    color: #1a478e;
  }

  .xp-programs-empty {
    margin: 14px 10px;
    color: #555;
    font-size: 12px;
  }

  .xp-start-footer {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    flex: none;
    padding: 6px 10px;
    background: linear-gradient(180deg, #3b7ad9 0%, #1a478e 100%);
  }

  .xp-start-footer button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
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
