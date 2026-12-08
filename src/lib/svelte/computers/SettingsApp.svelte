<script lang="ts">
// Flaxia Computers Settings: unkernel's Settings sections in an XP window
// body. Ported from unkernel's web/src/components/Settings.tsx, Options.tsx,
// DesktopSettings.tsx, StorageQuota.tsx and About.tsx (MIT, Copyright (C) 2026
// Pooya Parsa <pooya@pi0.io>).
import { tick } from 'svelte';
import { WALLPAPERS } from '../../computers/shell/desktop.ts';
import { fmtBytes, fmtUptime, plural } from '../../computers/shell/format.ts';
import Icon from '../../computers/shell/Icon.svelte';
import { COMMANDS, type CommandGroup, directKeys, PREFIX } from '../../computers/shell/keys.ts';
import type { ShellPrefs } from '../../computers/shell/prefs.ts';
import {
  nextSection,
  SETTINGS_SECTIONS,
  type SectionNavKey,
  type SettingsActions,
  type SettingsFacts,
  type SettingsSectionId,
} from '../../computers/shell/settings-model.ts';
import { t } from '../../i18n.ts';

let {
  facts,
  prefs,
  actions,
  section,
  onselect,
}: {
  facts: SettingsFacts;
  prefs: ShellPrefs;
  actions: SettingsActions;
  /** The section to show; when it changes, the app selects it. */
  section?: SettingsSectionId;
  /** Called whenever the user selects a section, so the shell can remember it. */
  onselect?: (section: SettingsSectionId) => void;
} = $props();

let selected = $state<SettingsSectionId>(SETTINGS_SECTIONS[0]!.id);
let rail: HTMLDivElement | undefined = $state();
let focused = false;

// The shell opens Settings on a section (Storage, Keyboard): follow it. The
// first run also focuses the selected tab, once the DOM has it.
$effect(() => {
  if (section !== undefined && section !== selected) selected = section;
  if (focused) return;
  focused = true;
  void tick().then(focusSelected);
});

const active = $derived(SETTINGS_SECTIONS.find((s) => s.id === selected) ?? SETTINGS_SECTIONS[0]!);
const storageUsage = $derived(facts.storage.usage ?? 0);
const storageQuota = $derived(facts.storage.quota ?? 0);
const storagePct = $derived(
  storageQuota > 0 ? Math.min(100, Math.max(0, Math.round((storageUsage / storageQuota) * 100))) : 0,
);
const online = $derived(facts.phase === 'running');
const memory = $derived(fmtBytes(facts.memoryMiB * 1024 * 1024));
const uptime = $derived(fmtUptime(facts.uptimeMs / 1000));
const netTest = 'wget -qO- http://deb.debian.org/debian/dists/trixie/Release | head';
const GROUP_NAMES: Record<CommandGroup, string> = {
  term: 'Terminal',
  window: 'Window',
  app: 'Apps',
  machine: 'Machine',
};

function select(id: SettingsSectionId): void {
  selected = id;
  onselect?.(id);
}

function focusSelected(): void {
  rail?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
}

async function onRailKeydown(event: KeyboardEvent): Promise<void> {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    select(selected);
    return;
  }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home' && event.key !== 'End') return;
  event.preventDefault();
  select(nextSection(selected, event.key as SectionNavKey));
  await tick();
  focusSelected();
}

function resetPc(): void {
  if (!window.confirm(t('computers.reset_confirm'))) return;
  void actions.reset();
}

/** Install the desktop disk (Firefox, OpenCode): replaces the data disk, so it confirms first. */
function installDesktop(): void {
  if (!window.confirm(t('computers.desktop_confirm'))) return;
  void actions.installDesktop();
}
</script>

<div class="settings-app">
  <div class="settings-body">
    <div
      class="settings-rail"
      role="tablist"
      aria-label="Settings sections"
      aria-orientation="vertical"
      tabindex="-1"
      bind:this={rail}
      onkeydown={onRailKeydown}
    >
      {#each SETTINGS_SECTIONS as s (s.id)}
        <button
          type="button"
          role="tab"
          id={`settings-tab-${s.id}`}
          class="settings-tab"
          aria-selected={selected === s.id}
          aria-controls="settings-panel"
          tabindex={selected === s.id ? 0 : -1}
          onclick={() => select(s.id)}
        >
          <Icon name={s.icon} size={16} />
          <span>{s.title}</span>
        </button>
      {/each}
    </div>

    <div
      class="settings-panel"
      id="settings-panel"
      role="tabpanel"
      aria-labelledby={`settings-tab-${selected}`}
      tabindex="-1"
    >
      <header class="settings-head">
        <h2><Icon name={active.icon} size={18} />{active.title}</h2>
        <p>{active.desc}</p>
      </header>

      {#if selected === 'machine'}
        <dl class="facts">
          <dt>CPUs</dt>
          <dd>{plural(facts.cpus, 'CPU')}</dd>
          <dt>Memory</dt>
          <dd>{memory} <span class="muted">({facts.memoryMiB} MiB)</span></dd>
          <dt>Kernel</dt>
          <dd>unkernel: Linux compiled to WebAssembly</dd>
          <dt>Boot</dt>
          <dd><span class="phase">{facts.phase}</span>{facts.message ? `: ${facts.message}` : ''}</dd>
        </dl>
        <fieldset class="group">
          <legend>Browser support</legend>
          <p class="status-line" class:ok={facts.support.ok} class:bad={!facts.support.ok}>
            {facts.support.ok ? 'This browser can run Flaxia Computers' : 'This browser cannot run Flaxia Computers'}
          </p>
          <dl class="facts">
            <dt>JSPI</dt>
            <dd>{facts.support.jspi ? 'available' : 'missing'}</dd>
            <dt>Cross-origin isolation</dt>
            <dd>{facts.support.crossOriginIsolated ? 'enabled' : 'missing'}</dd>
          </dl>
          {#if facts.support.problems.length}
            <ul class="problems">
              {#each facts.support.problems as problem}
                <li>{problem}</li>
              {/each}
            </ul>
          {/if}
        </fieldset>
        <div class="actions">
          <button type="button" class="xp-button" onclick={() => actions.openLogs()}>Open logs</button>
        </div>
      {:else if selected === 'storage'}
        <dl class="facts">
          <dt>Data disk</dt>
          <dd>{facts.diskName || 'none'}</dd>
          <dt>Disk size</dt>
          <dd>{fmtBytes(facts.diskBytes)}</dd>
        </dl>
        <fieldset class="group">
          <legend>Browser storage</legend>
          {#if storageQuota > 0}
            <div class="meter-row">
              <span>Site storage</span>
              <span class="muted">{fmtBytes(storageUsage)} used of {fmtBytes(storageQuota)}</span>
            </div>
            <div
              class="meter"
              role="meter"
              aria-label="Site storage"
              aria-valuemin="0"
              aria-valuemax={storageQuota}
              aria-valuenow={storageUsage}
              aria-valuetext={`${fmtBytes(storageUsage)} used of ${fmtBytes(storageQuota)}`}
            >
              <span class="meter-fill" style={`width: ${storagePct}%`}></span>
            </div>
            <p class="muted small">
              {storagePct}% used, {fmtBytes(Math.max(0, storageQuota - storageUsage))} free.
            </p>
          {:else}
            <p class="muted">The browser does not report its storage limit here.</p>
          {/if}
          <div class="actions">
            <button type="button" class="xp-button" onclick={() => void actions.refreshStorage()}>Refresh</button>
            <button type="button" class="xp-button" onclick={installDesktop}>{t('computers.desktop_install')}</button>
            <button type="button" class="xp-button danger" onclick={resetPc}>{t('computers.reset')}</button>
          </div>
        </fieldset>
        <p class="note">
          The Debian image is read-only: the system boots from it, and your changes live on the data disk, kept in this
          browser.
        </p>
      {:else if selected === 'network'}
        <p class="status-line" class:ok={online} class:bad={!online}>
          {online ? 'Online' : `Offline (${facts.phase})`}
        </p>
        <fieldset class="group">
          <legend>Wisp servers</legend>
          {#if facts.wispServers.length}
            <ul class="plain">
              {#each facts.wispServers as server (server)}
                <li><code>{server}</code></li>
              {/each}
            </ul>
          {:else}
            <p class="muted">None: the guest has no network.</p>
          {/if}
        </fieldset>
        <fieldset class="group">
          <legend>Routed hosts</legend>
          {#if Object.keys(facts.netRoutes).length}
            <table class="settings-table">
              <thead>
                <tr><th>Host</th><th>Answered by</th></tr>
              </thead>
              <tbody>
                {#each Object.entries(facts.netRoutes) as [host, target] (host)}
                  <tr><td><code>{host}</code></td><td><code>{target}</code></td></tr>
                {/each}
              </tbody>
            </table>
          {:else}
            <p class="muted">Every host goes through Wisp.</p>
          {/if}
        </fieldset>
        <div class="actions">
          <button type="button" class="xp-button" onclick={() => actions.openTerminal(netTest)}>Test in terminal</button>
        </div>
      {:else if selected === 'display'}
        <dl class="facts">
          <dt>Display</dt>
          <dd>{facts.display.width} × {facts.display.height}</dd>
          <dt>Current mode</dt>
          <dd>
            {facts.display.mode ? `${facts.display.mode.width} × ${facts.display.mode.height}` : 'none: no program has it open'}
          </dd>
          <dt>Sound</dt>
          <dd>{facts.audio.state ?? 'idle'}{facts.audio.playing ? ', playing' : ''}</dd>
        </dl>
        <div class="actions">
          <button type="button" class="xp-button" onclick={() => actions.openDisplay()}>Open display</button>
          <button
            type="button"
            class="xp-button"
            disabled={facts.audio.playing}
            onclick={() => actions.enableSound()}
          >{t('computers.enable_sound')}</button>
        </div>
        <fieldset class="group">
          <legend>Terminal</legend>
          <label class="slider-row" for="settings-font">
            <span>Font size</span>
            <output for="settings-font">{prefs.fontSize} px</output>
          </label>
          <input
            id="settings-font"
            type="range"
            min="10"
            max="24"
            step="1"
            value={prefs.fontSize}
            oninput={(e) => actions.setPref('fontSize', Number(e.currentTarget.value))}
          />
        </fieldset>
      {:else if selected === 'desktop'}
        <fieldset class="group">
          <legend>Wallpaper</legend>
          <div class="wallpapers">
            {#each WALLPAPERS as w (w.id)}
              <button
                type="button"
                class="wallpaper"
                class:selected={prefs.wallpaper === w.id}
                aria-pressed={prefs.wallpaper === w.id}
                title={w.title}
                onclick={() => actions.setPref('wallpaper', w.id)}
              >
                <span class="wallpaper-thumb" style={`background: ${w.css}`}></span>
                <span class="wallpaper-title">{w.title}</span>
              </button>
            {/each}
          </div>
          <label class="slider-row" for="settings-dim">
            <span>Dim</span>
            <output for="settings-dim">{prefs.dim}%</output>
          </label>
          <input
            id="settings-dim"
            type="range"
            min="0"
            max="80"
            step="5"
            value={prefs.dim}
            oninput={(e) => actions.setPref('dim', Number(e.currentTarget.value))}
          />
        </fieldset>
        <fieldset class="group">
          <legend>Effects</legend>
          <label class="check">
            <input type="checkbox" checked={prefs.blur} onchange={(e) => actions.setPref('blur', e.currentTarget.checked)} />
            Blur the wallpaper
          </label>
          <label class="check">
            <input
              type="checkbox"
              checked={prefs.taskbarAutoHide}
              onchange={(e) => actions.setPref('taskbarAutoHide', e.currentTarget.checked)}
            />
            Auto-hide the taskbar
          </label>
          <label class="check">
            <input
              type="checkbox"
              checked={prefs.animations}
              onchange={(e) => actions.setPref('animations', e.currentTarget.checked)}
            />
            Window animations
          </label>
        </fieldset>
      {:else if selected === 'keys'}
        <p class="note">
          Anywhere: press <kbd>{PREFIX}</kbd>, then a key. Press it twice to send it itself; digits 1 to 9 switch
          terminals.
        </p>
        <table class="settings-table keys">
          <thead>
            <tr><th>Keys</th><th>Direct</th><th>Group</th><th>Action</th></tr>
          </thead>
          <tbody>
            {#each COMMANDS as cmd (cmd.id)}
              <tr>
                <td class="keys">
                  {#each cmd.keys as key, i (key)}{#if i > 0}<span class="sep"> / </span>{/if}<kbd>{PREFIX}</kbd>
                    <kbd>{key}</kbd>{/each}
                </td>
                <td class="direct">{directKeys(cmd).join(', ') || '–'}</td>
                <td>{GROUP_NAMES[cmd.group]}</td>
                <td>{cmd.label}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {:else if selected === 'session'}
        <dl class="facts">
          <dt>Uptime</dt>
          <dd>{uptime}</dd>
          <dt>State</dt>
          <dd><span class="phase">{facts.phase}</span>{facts.message ? `: ${facts.message}` : ''}</dd>
        </dl>
        <div class="actions">
          <button
            type="button"
            class="xp-button"
            disabled={facts.phase === 'stopped'}
            onclick={() => actions.powerOff()}
          >{t('computers.power_off')}</button>
          <button type="button" class="xp-button" onclick={() => actions.retry()}>Restart</button>
          <button type="button" class="xp-button danger" onclick={resetPc}>{t('computers.reset')}</button>
        </div>
        <p class="note">
          Power off stops the PC. Restart boots it again. Reset deletes every change and starts again from the image.
        </p>
      {:else}
        <p class="about-lead">
          <strong>Flaxia Computers</strong> on <strong>unkernel</strong>: Debian 13 user space and the wland desktop,
          running in this browser tab.
        </p>
        <dl class="facts">
          <dt>Kernel</dt>
          <dd>Linux (unkernel, WebAssembly)</dd>
          <dt>Desktop</dt>
          <dd>wland (Wayland)</dd>
          <dt>User space</dt>
          <dd>Debian 13</dd>
          <dt>Display</dt>
          <dd>{facts.display.width} × {facts.display.height}</dd>
          <dt>Machine</dt>
          <dd>{plural(facts.cpus, 'CPU')}, {memory}</dd>
        </dl>
        <fieldset class="group">
          <legend>Credits</legend>
          <ul class="credits">
            <li><strong>unkernel</strong>: the WebAssembly Linux kernel and browser SDK</li>
            <li><strong>wland</strong>: the Wayland desktop</li>
            <li><strong>wterm</strong>: the terminal</li>
            <li><strong>Svelte</strong>: the user interface</li>
            <li><strong>Debian</strong>: the guest user space</li>
          </ul>
        </fieldset>
        <fieldset class="group">
          <legend>Licenses</legend>
          <dl class="facts">
            <dt>Flaxia Computers</dt>
            <dd>AGPL-3.0-only</dd>
            <dt>unkernel SDK</dt>
            <dd>MIT</dd>
            <dt>Linux kernel</dt>
            <dd>GPL-2.0-only</dd>
            <dt>wland</dt>
            <dd>MPL-2.0 AND MIT</dd>
          </dl>
        </fieldset>
      {/if}
    </div>
  </div>
</div>

<style>
  .settings-app {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: #ece9d8;
    color: #000;
    color-scheme: light;
    font-family: "Pixelated MS Sans Serif", Tahoma, "Segoe UI", sans-serif;
    font-size: 12px;
    line-height: 1.35;
  }

  .settings-body {
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
  }

  /* XP's task pane: the blue rail, with the selected section in white. */
  .settings-rail {
    flex: 0 0 172px;
    min-height: 0;
    overflow: auto;
    padding: 6px 4px;
    border-right: 1px solid #1c4a9c;
    background: linear-gradient(180deg, #2c6fcb 0%, #0a246a 100%);
  }

  .settings-tab {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 4px 6px;
    border: 1px solid transparent;
    border-radius: 3px;
    background: transparent;
    color: #fff;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .settings-tab:hover {
    background: rgba(255, 255, 255, 0.18);
  }

  .settings-tab[aria-selected="true"] {
    border-color: #fff;
    background: #fff;
    color: #0a246a;
    font-weight: 700;
  }

  .settings-tab:focus-visible {
    outline: 1px dotted #fff;
    outline-offset: -3px;
  }

  .settings-tab[aria-selected="true"]:focus-visible {
    outline-color: #0a246a;
  }

  .settings-panel {
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    padding: 8px 12px 16px;
    background: #fff;
  }

  .settings-head {
    margin-bottom: 8px;
    padding-bottom: 6px;
    border-bottom: 1px solid #aca899;
  }

  .settings-head h2 {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 3px;
    font-size: 13px;
    font-weight: 700;
  }

  .settings-head p {
    margin: 0;
    color: #555;
  }

  .group {
    margin: 0 0 10px;
    padding: 5px 8px 8px;
    border: 1px solid #aca899;
    border-top-color: #fff;
  }

  .group legend {
    padding: 0 3px;
    font-weight: 700;
  }

  .facts {
    display: grid;
    grid-template-columns: minmax(110px, max-content) 1fr;
    gap: 2px 12px;
    margin: 0 0 8px;
  }

  .facts dt {
    color: #333;
  }

  .facts dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .muted {
    color: #666;
  }

  .small {
    font-size: 11px;
  }

  .note {
    margin: 8px 0;
    color: #555;
  }

  .phase {
    font-weight: 700;
  }

  .status-line {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 8px;
    padding: 2px 8px;
    border: 1px solid #aca899;
    background: #fff;
  }

  .status-line::before {
    content: "";
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #a00;
  }

  .status-line.ok::before {
    background: #2e7d32;
  }

  .status-line.bad {
    color: #a00;
  }

  .problems {
    margin: 4px 0 0;
    padding-left: 18px;
    color: #a00;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 8px 0;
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
    cursor: pointer;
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

  .xp-button.danger {
    color: #a00;
  }

  .check {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 1px 0;
    cursor: pointer;
  }

  .check:hover {
    color: #0a246a;
  }

  input[type="checkbox"] {
    width: 13px;
    height: 13px;
    margin: 0;
  }

  input[type="range"] {
    display: block;
    width: min(260px, 100%);
    margin: 0 0 6px;
    accent-color: #0a246a;
  }

  .slider-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    max-width: 280px;
    margin: 6px 0 2px;
  }

  .slider-row output {
    color: #333;
    font-variant-numeric: tabular-nums;
  }

  .meter-row {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px 12px;
    margin-bottom: 3px;
  }

  .meter {
    height: 14px;
    padding: 1px;
    border: 1px solid #aca899;
    background: #fff;
    box-shadow: inset 1px 1px #d0cec0;
  }

  .meter-fill {
    display: block;
    height: 100%;
    background: linear-gradient(180deg, #3f8cf3, #0a246a);
  }

  .wallpapers {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
    gap: 6px;
    max-width: 520px;
    margin: 4px 0 8px;
  }

  .wallpaper {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 3px;
    border: 1px solid #aca899;
    background: #ece9d8;
    font: inherit;
    cursor: pointer;
  }

  .wallpaper:hover {
    border-color: #0a246a;
  }

  .wallpaper.selected {
    border-color: #0a246a;
    background: #d8e4f8;
    box-shadow: 0 0 0 1px #0a246a;
  }

  .wallpaper-thumb {
    display: block;
    aspect-ratio: 16 / 10;
    border: 1px solid #7f9db9;
  }

  .wallpaper-title {
    font-size: 11px;
    text-align: center;
  }

  .settings-table {
    width: 100%;
    border: 1px solid #aca899;
    border-collapse: collapse;
    background: #fff;
    font-size: 12px;
  }

  .settings-table th {
    position: sticky;
    top: 0;
    padding: 2px 6px;
    border-bottom: 1px solid #aca899;
    background: #ece9d8;
    text-align: left;
    font-weight: 700;
  }

  .settings-table td {
    padding: 2px 6px;
    border-bottom: 1px solid #f0efe0;
    vertical-align: top;
  }

  .settings-table tbody tr:hover td {
    background: #e8eef8;
  }

  .keys {
    white-space: nowrap;
  }

  .sep {
    color: #888;
  }

  .direct {
    color: #555;
    white-space: nowrap;
  }

  kbd {
    display: inline-block;
    min-width: 12px;
    padding: 0 3px;
    border: 1px solid #aca899;
    border-bottom-width: 2px;
    border-radius: 2px;
    background: #fff;
    font-family: inherit;
    font-size: 11px;
    line-height: 14px;
    text-align: center;
  }

  code {
    font-family: var(--font-mono, ui-monospace, "Courier New", monospace);
    font-size: 11px;
    overflow-wrap: anywhere;
  }

  .plain {
    margin: 0;
    padding-left: 18px;
  }

  .credits {
    margin: 0;
    padding-left: 18px;
  }

  .about-lead {
    margin: 0 0 8px;
  }
</style>
