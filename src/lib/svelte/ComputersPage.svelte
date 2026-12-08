<script lang="ts">
// Flaxia Computers: a per-account Debian 13 PC in a Flaxia page.
//
// unkernel runs the kernel, wland the guest's Wayland desktop (its windows
// are hosted in this page). This component is the XP shell around them,
// ported from unkernel's PC UI: the taskbar/dock, the launcher, the page's
// own windows (with their open/close/minimize effects), the Settings app,
// the shortcuts and the app runtime. Keep the shell's own DOM outside
// wland's container: wland owns its children and removes them on dispose.
import { onMount } from 'svelte';
import { t } from '../../lib/i18n.ts';
import { navigate } from '../../lib/navigation.ts';
import '../computers/xp.css';
import '../computers/shell.css';
import type { SupportReport } from 'unkernel/web';
import type { WindowEntry } from 'wland/client';
import { groupsFromApps, readGuestApps } from '../../lib/computers/apps/guest-apps.ts';
import { appById, GROUPS } from '../../lib/computers/apps/index.ts';
import { setPageHost } from '../../lib/computers/apps/page-host.ts';
import type { App, TerminalApp } from '../../lib/computers/apps/types.ts';
import {
  COMPUTERS_CPUS,
  COMPUTERS_DISK_BYTES,
  COMPUTERS_DISPLAY_HEIGHT,
  COMPUTERS_DISPLAY_WIDTH,
  COMPUTERS_MEMORY_MIB,
  COMPUTERS_NET_ROUTES,
  computersDiskName,
  computersImageUrl,
  computersWispServers,
} from '../../lib/computers/config.ts';
import { startDisplaySurface } from '../../lib/computers/display.ts';
import { ComputersRuntime, type ComputersStatus } from '../../lib/computers/runtime.ts';
import { aptState, type LaunchCapabilities, launchApp } from '../../lib/computers/shell/app-runtime.ts';
import { wallpaperCss } from '../../lib/computers/shell/desktop.ts';
import { playEffect, type Rect } from '../../lib/computers/shell/effects.ts';
import { fmtBytes, fmtUptime } from '../../lib/computers/shell/format.ts';
import { GuestTiler } from '../../lib/computers/shell/guest-wm.ts';
import Icon from '../../lib/computers/shell/Icon.svelte';
import type { ComputersIconName } from '../../lib/computers/shell/icons.ts';
import { installShortcuts } from '../../lib/computers/shell/keys.ts';
import { type PageWindowId, PageWindows } from '../../lib/computers/shell/page-windows.svelte.ts';
import { onPinsChange, pins as pinList } from '../../lib/computers/shell/pins.ts';
import { loadPrefs, PREFS_KEY, type ShellPrefs, savePrefs } from '../../lib/computers/shell/prefs.ts';
import type { SettingsActions, SettingsFacts, SettingsSectionId } from '../../lib/computers/shell/settings-model.ts';
import { shellActions } from '../../lib/computers/shell/shell-actions.ts';
import type { Size } from '../../lib/computers/shell/snap.ts';
import { closeTab, noTabs, openTab, selectTab, type TerminalTabs } from '../../lib/computers/shell/terminal-tabs.ts';
import { type TaskbarEntry, taskbarEntries } from '../../lib/computers/shell/window-model.ts';
import { snapshotWindows } from '../../lib/computers/taskbar.ts';
import AppGlyph from '../../lib/svelte/computers/AppGlyph.svelte';
import BootScreen from '../../lib/svelte/computers/BootScreen.svelte';
import DesktopMenu from '../../lib/svelte/computers/DesktopMenu.svelte';
import SettingsApp from '../../lib/svelte/computers/SettingsApp.svelte';
import StartMenu from '../../lib/svelte/computers/StartMenu.svelte';
import Taskbar from '../../lib/svelte/computers/Taskbar.svelte';
import TaskManager from '../../lib/svelte/computers/TaskManager.svelte';
import TerminalView from '../../lib/svelte/computers/TerminalView.svelte';
import WindowFrame from '../../lib/svelte/computers/WindowFrame.svelte';

interface ComputersUser {
  id: string;
  username: string;
}
let { currentUser }: { currentUser: ComputersUser } = $props();

// ---- the machine -------------------------------------------------------
let stage = $state<HTMLElement>();
let desktop = $state<HTMLElement>();
let displayCanvas = $state<HTMLCanvasElement>();
let runtime = $state<ComputersRuntime | null>(null);
let status = $state<ComputersStatus>({ phase: 'idle', message: '' });
let support = $state<SupportReport | null>(null);
let logs = $state<string[]>([]);
let guestWindows = $state<WindowEntry[]>([]);
let waylandReady = $state(false);
let displayMode = $state<{ width: number; height: number } | null>(null);
let soundState = $state<string | undefined>(undefined);
let soundPlaying = $state(false);
let busy = $state(false);
let actionError = $state('');
let notice = $state('');
let appStatus = $state('');
let bootedAt = $state(0);
let uptimeMs = $state(0);
let clock = $state('');
let prefixArmed = $state(false);
let storage = $state<{ usage?: number; quota?: number }>({});
const apt = aptState();
let tiler: GuestTiler | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

// ---- the shell ---------------------------------------------------------
const windows = new PageWindows();
let prefs = $state<ShellPrefs>(loadPrefs());
/** The Start menu's page: the main menu or the All Programs app list. */
let startView = $state<'main' | 'programs'>('main');
let startOpen = $state(false);
/** The Terminal window's tabs, one session each (terminal-tabs.ts). */
let tabs = $state<TerminalTabs>(noTabs);
/** The apps installed in the guest, from its desktop entries (re-read when the menu opens). */
let guestApps = $state<TerminalApp[]>([]);
let desktopMenu = $state<{ x: number; y: number } | null>(null);
let settingsSection = $state<SettingsSectionId>('machine');
type SystemTab = 'status' | 'env' | 'log' | 'errors';
let systemSection = $state<SystemTab>('log');
const SYSTEM_TABS: { id: SystemTab; label: string }[] = [
  { id: 'status', label: 'Status' },
  { id: 'env', label: 'Environment' },
  { id: 'log', label: 'Kernel log' },
  { id: 'errors', label: 'Errors' },
];
function openSystem(section: SystemTab = 'status'): void {
  systemSection = section;
  windows.open('logs', area());
}

const area = (): Size => ({ w: stage?.clientWidth ?? 1280, h: stage?.clientHeight ?? 800 });

const started = $derived(status.phase === 'running');
const maximized = $derived(
  Object.values(windows.windows).some((w) => w.open && w.maximized) || guestWindows.some((w) => w.maximized),
);
const capabilities = $derived<LaunchCapabilities>({
  display: true,
  net: true,
  sound: true,
  wayland: waylandReady,
  vk: typeof navigator !== 'undefined' && !!(navigator as Navigator & { gpu?: unknown }).gpu,
  serial: false,
  bluetooth: false,
  camera: false,
  cpus: COMPUTERS_CPUS,
  distro: 'debian',
});
/** The guest's installed apps as launcher folders. */
const guestGroups = $derived(groupsFromApps(guestApps));
/** Every app the page knows now: the static catalog and the installed ones. */
const allApps = $derived([...GROUPS.flatMap((g) => g.apps), ...guestGroups.flatMap((g) => g.apps)]);
/** The app with this id, from either. */
const findApp = (id: string): App | undefined => allApps.find((a) => a.id === id);
/** What the Start menu lists: the page's own apps, then what the guest has installed. */
const launcherGroups = $derived([...GROUPS.filter((g) => g.inline), ...guestGroups]);
/** The installed apps, read from the guest (cheap); a failure keeps the last list. */
async function refreshGuestApps(): Promise<void> {
  const vm = runtime?.kernel;
  if (!vm) return;
  try {
    guestApps = await readGuestApps(vm);
  } catch {
    // The guest may still be booting or held: the next open tries again.
  }
}
$effect(() => {
  if (startOpen) void refreshGuestApps();
});
const pinnedApps = $derived(prefs.pins.map((id) => findApp(id)).filter((a): a is App => !!a));
const pinnedTiles = $derived(
  pinnedApps.map((app) => ({
    id: app.id,
    title: app.title,
    icon: appIconName(app),
    running: appRunning(app.id),
    active: appActive(app.id),
  })),
);
const errors = $derived(
  [
    ...(actionError ? [actionError] : []),
    ...logs.filter((line) => /\b(error|failed|failure|panic|exception|refused|denied)\b/i.test(line)),
  ].slice(-100),
);
const taskItems = $derived(
  taskbarEntries(
    Object.values(windows.windows).map((w) => ({
      id: w.id,
      title: w.title,
      icon: w.icon,
      open: w.open,
      minimized: w.minimized,
      focused: w.focused,
    })),
    guestWindows.map((w) => ({
      key: w.key,
      title: w.title,
      appId: w.appId,
      focused: w.focused,
      minimized: w.minimized,
    })),
  ),
);
// Task Manager's inputs (its pure helpers are shell/task-manager.ts).
const taskGuest = $derived(
  status.phase === 'running' && runtime?.kernel
    ? {
        run: async (command: string, args?: string[]) => {
          const vm = runtime?.kernel;
          if (!vm) return { stdout: '', stderr: 'The PC is not running.', exitCode: 1 };
          return vm.exec(command, args, { user: 'user', timeout: 30_000 });
        },
      }
    : null,
);
const taskApps = $derived(
  taskItems.map((item) => ({
    id: item.id,
    title: item.title,
    icon: item.icon,
    active: item.active,
    minimized: item.minimized,
    kind: item.kind,
  })),
);
const taskMachine = $derived({
  cpus: COMPUTERS_CPUS,
  memoryMiB: COMPUTERS_MEMORY_MIB,
  diskName: computersDiskName(currentUser.id),
  diskBytes: COMPUTERS_DISK_BYTES,
  storage,
  uptimeMs,
});
const settingsFacts = $derived<SettingsFacts>({
  phase: status.phase,
  message: status.message,
  cpus: COMPUTERS_CPUS,
  memoryMiB: COMPUTERS_MEMORY_MIB,
  diskName: computersDiskName(currentUser.id),
  diskBytes: COMPUTERS_DISK_BYTES,
  display: { width: COMPUTERS_DISPLAY_WIDTH, height: COMPUTERS_DISPLAY_HEIGHT, mode: displayMode },
  audio: { state: soundState, playing: soundPlaying },
  wispServers: computersWispServers(import.meta.env.VITE_COMPUTERS_WISP_SERVERS),
  netRoutes: COMPUTERS_NET_ROUTES,
  support: {
    ok: support?.ok ?? false,
    problems: support?.problems ?? ['Not checked yet'],
    jspi: support?.jspi ?? false,
    crossOriginIsolated: typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated,
  },
  storage,
  uptimeMs,
});
const settingsActions: SettingsActions = {
  openLogs: () => openSystem('log'),
  openDisplay: () => openDisplay(),
  enableSound: () => enableSound(),
  powerOff: () => void powerOff(),
  retry: () => void retry(),
  reset: () => reset(),
  openTerminal: (command) => void openTerminalWindow(command).catch(showGuestError),
  refreshStorage: () => refreshStorage(),
  setPref: (key, value) => setPref(key, value),
  onclose: () => {
    const id = windows.focusedId;
    if (id) windows.close(id);
  },
};

// ---- lifecycle ---------------------------------------------------------
onMount(() => {
  const tickClock = () => {
    clock = new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    if (bootedAt) uptimeMs = Date.now() - bootedAt;
  };
  tickClock();
  const timer = setInterval(tickClock, 1000);

  runtime = makeRuntime();
  void runtime.boot();

  setPageHost({
    openTerminal: () => void openTerminalWindow().catch(showGuestError),
    openSettings: (section) => openSettings(section as SettingsSectionId | undefined),
    openSystem: (section) => openSystem((section as SystemTab) ?? 'status'),
    openDocs: () => windows.open('about', area()),
    openPreview: () => void openTerminalWindow('ss -ltn'),
    workspaceWidth: () => area().w,
  });

  const removeKeys = installShortcuts(shortcuts, { onPrefix: (armed) => (prefixArmed = armed) });
  // The ported pins module owns the taskbar's list; mirror it into the prefs state.
  prefs = { ...prefs, pins: pinList() };
  const removePins = onPinsChange(() => {
    prefs = { ...prefs, pins: pinList() };
  });
  // The same Alt+F9/F10 bindings wland gives the guest's windows, for the
  // page's own (Alt+F11 fullscreen is the browser's).
  const onAltKeys = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && startOpen) {
      e.preventDefault();
      startOpen = false;
      return;
    }
    // XP's Task Manager chord works everywhere.
    if (e.ctrlKey && e.shiftKey && e.key === 'Escape') {
      e.preventDefault();
      openTaskManager();
      return;
    }
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    const id = windows.focusedId;
    if (!id) return;
    if (e.key === 'F9') {
      e.preventDefault();
      windows.minimize(id);
    } else if (e.key === 'F10') {
      e.preventDefault();
      windows.toggleMax(id, area());
    }
  };
  window.addEventListener('keydown', onAltKeys);
  // Another tab changed the shell's preferences (pins, wallpaper): follow it.
  const onStorage = (e: StorageEvent) => {
    if (e.key === PREFS_KEY || e.key === null) prefs = loadPrefs();
  };
  window.addEventListener('storage', onStorage);
  void refreshStorage();
  return () => {
    clearInterval(timer);
    removeKeys();
    removePins();
    window.removeEventListener('keydown', onAltKeys);
    window.removeEventListener('storage', onStorage);
    setPageHost(null);
    void runtime?.dispose();
  };
});

function makeRuntime(): ComputersRuntime {
  return new ComputersRuntime({
    accountId: currentUser.id,
    imageUrl: computersImageUrl(import.meta.env.VITE_COMPUTERS_IMAGE_URL),
    wispServers: computersWispServers(import.meta.env.VITE_COMPUTERS_WISP_SERVERS),
    desktop: desktop as HTMLElement,
    onStatus: (next) => {
      status = next;
      support = runtime?.support ?? support;
      if (next.phase === 'running' && !bootedAt) bootedAt = Date.now();
      if (next.phase === 'running') syncWindows();
    },
    onLog: (line) => {
      logs = [...logs.slice(-199), line];
    },
    onWindowsChange: () => syncWindows(),
    onDisplayChange: (mode) => {
      displayMode = mode;
      if (mode) windows.open('display', area());
    },
    onAudioChange: () => {
      soundState = runtime?.audioState;
      soundPlaying = runtime?.audioPlaying ?? false;
    },
  });
}

function syncWindows(): void {
  const wland = runtime?.wland;
  guestWindows = snapshotWindows(wland);
  waylandReady = !!wland;
  if (wland && !tiler) tiler = new GuestTiler(wland.engine, area);
  // The guest's focused window owns the keyboard: no page window stays
  // pressed then (one focused list for the taskbar).
  if (guestWindows.some((w) => w.focused)) {
    for (const w of Object.values(windows.windows)) w.focused = false;
  }
  syncGuestVisibility();
}

// A page window taking the focus takes the keyboard from the guest.
$effect(() => {
  if (windows.focusedId) runtime?.wland?.input.blur();
});

// The Display canvas: the surface exists only while its window is open and
// not minimized, so a hidden display stops painting and releasing input.
$effect(() => {
  const display = windows.get('display');
  if (!display.open || display.minimized || !displayCanvas || !runtime || !displayMode) return;
  const surface = startDisplaySurface(displayCanvas, runtime);
  return () => surface.dispose();
});

// ---- page windows ------------------------------------------------------
/** The guest can take commands: the desktop is running and the kernel is up. */
function guestRunning(): boolean {
  return status.phase === 'running' && !!runtime?.kernel;
}

/** Show why a guest action failed (the Errors tab keeps it). */
function showGuestError(error: unknown): void {
  actionError = error instanceof Error ? error.message : String(error);
  openSystem('errors');
}

async function openTerminalWindow(command?: string): Promise<void> {
  if (!guestRunning()) {
    setNotice('The PC is still starting. Try again in a moment.');
    return;
  }
  windows.open('terminal', area());
  tabs = openTab(tabs, command);
}

/** Close a tab and hang up its shell; the window closes with its last tab. */
async function closeTerminalTab(id: string): Promise<void> {
  tabs = closeTab(tabs, id);
  await runtime?.closeTerminal(id);
  if (!tabs.tabs.length) windows.close('terminal');
}

/** A tab's terminal failed to start: say why, and drop the tab. */
function terminalFailed(id: string, message: string): void {
  actionError = `The terminal could not start: ${message}`;
  void closeTerminalTab(id);
}

// The Terminal window closed (its ×, or a tab closing the last one): hang up
// every shell it held.
$effect(() => {
  if (windows.windows.terminal.open || !tabs.tabs.length) return;
  for (const tab of tabs.tabs) void runtime?.closeTerminal(tab.id);
  tabs = noTabs;
});

function openDisplay(): void {
  windows.open('display', area());
}

function openTaskManager(): void {
  windows.open('taskmanager', area());
}

/** End a Task Manager row: close a page window or ask a guest window to close. */
function endTask(id: string): void {
  if (id.startsWith('page:')) windows.close(id.slice(5) as PageWindowId);
  else guestWindows.find((w) => w.key === id.slice(6))?.close();
}

/** Switch to a Task Manager row: restore/raise it. */
function switchToTask(id: string): void {
  if (id.startsWith('page:')) windows.restore(id.slice(5) as PageWindowId);
  else guestWindows.find((w) => w.key === id.slice(6))?.raise();
}

function openSettings(section?: SettingsSectionId): void {
  if (section) settingsSection = section;
  windows.open('settings', area());
}

function appIconName(app: App): ComputersIconName {
  if (app.id === 'terminal') return 'terminal';
  if (app.id === 'settings') return 'sys';
  if (app.id === 'system') return 'log';
  if (app.id === 'docs') return 'docs';
  if (app.id === 'firefox') return 'explore';
  if (app.id === 'minecraft') return 'game';
  if (app.id === 'display') return 'monitor';
  return 'grid';
}

function appRunning(appId: string): boolean {
  if (appId === 'terminal') return windows.get('terminal').open;
  if (appId === 'settings') return windows.get('settings').open;
  if (appId === 'system') return windows.get('logs').open;
  if (appId === 'docs') return windows.get('about').open;
  return guestWindows.some((w) => w.appId === appId || (!!w.appId && w.appId.startsWith(appId)));
}

function appActive(appId: string): boolean {
  if (appId === 'terminal') return windows.get('terminal').focused;
  if (appId === 'settings') return windows.get('settings').focused;
  if (appId === 'system') return windows.get('logs').focused;
  if (appId === 'docs') return windows.get('about').focused;
  return guestWindows.some((w) => w.focused && (w.appId === appId || (!!w.appId && w.appId.startsWith(`${appId}-`))));
}

function tileFor(taskId: string): DOMRect | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector<HTMLElement>(`.taskbar-app[data-task-id="${taskId}"]`)?.getBoundingClientRect() ?? null;
}

function taskTileRect(id: PageWindowId): DOMRect | null {
  return tileFor(`page:${id}`);
}

// ---- the guest windows' minimize/restore effects -------------------------
// wland's view no longer hides minimized windows (manageDisplay: false), so
// this hides them after flying them into their taskbar button, as unkernel's
// wmfx does for its own windows, and flies them back out on restore.
const hiddenGuests = new Set<string>();

function tileRectFor(taskId: string): Rect | null {
  const r = tileFor(taskId);
  return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
}

function syncGuestVisibility(): void {
  const wland = runtime?.wland;
  if (!wland) {
    hiddenGuests.clear();
    return;
  }
  const live = new Set(guestWindows.map((w) => w.key));
  for (const key of hiddenGuests) if (!live.has(key)) hiddenGuests.delete(key);
  for (const w of guestWindows) {
    const el = wland.view.window(w.key)?.element;
    if (!el) continue;
    const tile = tileRectFor(`guest:${w.key}`);
    if (w.minimized && !hiddenGuests.has(w.key)) {
      hiddenGuests.add(w.key);
      el.style.pointerEvents = 'none';
      const anim = playEffect(el, 'minimize', { tile });
      const hide = () => {
        if (hiddenGuests.has(w.key)) el.style.display = 'none';
        el.style.pointerEvents = '';
      };
      if (anim) void anim.finished.then(hide).catch(hide);
      else hide();
    } else if (!w.minimized && hiddenGuests.has(w.key)) {
      hiddenGuests.delete(w.key);
      el.style.display = '';
      playEffect(el, 'restore', { tile });
    }
  }
}

// ---- launching apps ----------------------------------------------------
async function launch(app: App): Promise<void> {
  startOpen = false;
  if (app.kind === 'page') {
    app.open();
    return;
  }
  if (!guestRunning()) {
    setNotice('The PC is still starting. Try again in a moment.');
    return;
  }
  busy = true;
  actionError = '';
  appStatus = `Starting ${app.title}…`;
  try {
    await launchApp(app, {
      vm: runtime.kernel,
      capabilities,
      apt,
      openTerminal: (command) => openTerminalWindow(command),
      runDetached: (command) =>
        runtime ? runtime.runDetached(command) : Promise.reject(new Error('Flaxia Computers is not running')),
      log: (line) => {
        logs = [...logs.slice(-199), line];
      },
      status: (update) => {
        appStatus = update.message;
      },
    });
  } catch (error) {
    actionError = error instanceof Error ? error.message : String(error);
    openSystem('errors');
  } finally {
    busy = false;
    appStatus = '';
  }
}

function launchById(id: string): void {
  // A tile stands for its app's window: show that one instead of starting
  // another (unkernel's Dock does the same).
  const pageWindow = windows.windows[id as PageWindowId];
  if (pageWindow?.open) {
    windows.restore(id as PageWindowId);
    return;
  }
  const guest = guestWindows.filter((w) => w.appId === id || (!!w.appId && w.appId.startsWith(`${id}-`))).at(-1);
  if (guest) {
    guest.raise();
    return;
  }
  const app = findApp(id);
  if (app) void launch(app);
  else void openTerminalWindow(id);
}

function setPref<K extends keyof ShellPrefs>(key: K, value: ShellPrefs[K]): void {
  prefs = savePrefs({ [key]: value } as Partial<ShellPrefs>);
}

// ---- taskbar actions ---------------------------------------------------
function activateItem(item: TaskbarEntry): void {
  if (item.kind === 'page') windows.restore(item.id.slice(5) as PageWindowId);
  else guestWindows.find((w) => w.key === item.guestKey)?.restore();
}

function minimizeItem(item: TaskbarEntry): void {
  if (item.kind === 'page') windows.minimize(item.id.slice(5) as PageWindowId);
  else guestWindows.find((w) => w.key === item.guestKey)?.minimize();
}

function closeItem(item: TaskbarEntry): void {
  if (item.kind === 'page') windows.close(item.id.slice(5) as PageWindowId);
  else guestWindows.find((w) => w.key === item.guestKey)?.close();
}

function maximizeItem(item: TaskbarEntry): void {
  if (item.kind === 'page') {
    windows.toggleMax(item.id.slice(5) as PageWindowId, area());
    return;
  }
  const w = guestWindows.find((x) => x.key === item.guestKey);
  if (w) w.setMaximized(!w.maximized);
}

function tileItem(item: TaskbarEntry, side: 'left' | 'right'): void {
  if (item.kind === 'page') {
    windows.snap(item.id.slice(5) as PageWindowId, side, area());
    return;
  }
  const entry = guestWindows.find((w) => w.key === item.guestKey);
  if (!entry || !tiler) return;
  const size = runtime?.wland?.view.window(entry.key)?.acked;
  tiler.toggle(
    { entry, size: size && size.width > 0 && size.height > 0 ? { w: size.width, h: size.height } : null },
    side,
  );
}

// ---- shell actions (keyboard) -----------------------------------------
const shortcuts = shellActions({
  openConsole: () => void openTerminalWindow(),
  newTab: () => void openTerminalWindow(),
  newWindow: () => void openTerminalWindow(),
  closeTab: () => void (tabs.active ? closeTerminalTab(tabs.active) : Promise.resolve(windows.close('terminal'))),
  openSystem: (section) => openSystem((section as SystemTab) ?? 'status'),
  openSettings: (section) => openSettings(section as SettingsSectionId | undefined),
  openStorage: () => openSettings('storage'),
  openEnv: () => openSystem('env'),
  openLog: () => openSystem('log'),
  openErrors: () => openSystem('errors'),
  openKeys: () => openSettings('keys'),
  toggleDisplay: () =>
    windows.get('display').open
      ? windows.get('display').minimized
        ? windows.restore('display')
        : windows.minimize('display')
      : openDisplay(),
  toggleWayland: () => {
    const top = guestWindows.filter((w) => !w.minimized).at(-1);
    if (top) top.raise();
    else setNotice('No Wayland app is running yet.');
  },
  // Ctrl-A o: the All Programs list (the Start menu's second page).
  toggleLauncher: () => {
    if (startOpen && startView === 'programs') startOpen = false;
    else {
      startOpen = true;
      startView = 'programs';
    }
  },
  togglePreview: () => void launchById('firefox'),
  copyDiagnostics: () => void copyDiagnostics(),
  reboot: () => void reboot(),
  suspend: () => void powerOff(),
  openAbout: () => windows.open('about', area()),
  snap: (arrow) => {
    const id = windows.focusedId;
    if (id) windows.snapArrow(id, arrow, area());
  },
  selectTerminal: (n) => {
    tabs = selectTab(tabs, n);
    windows.restore('terminal');
  },
});

// ---- commands ----------------------------------------------------------
async function run(action: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  actionError = '';
  try {
    await action();
  } catch (error) {
    actionError = error instanceof Error ? error.message : String(error);
  } finally {
    busy = false;
  }
}

function enableSound(): void {
  runtime?.startAudio();
  soundState = runtime?.audioState;
}

async function powerOff(): Promise<void> {
  startOpen = false;
  windows.close('terminal');
  await run(async () => {
    await runtime?.shutdown();
  });
  // The PC is off: back to Flaxia's home, not a dead desktop.
  await navigate('/home').catch(() => {});
}

function reset(): void {
  startOpen = false;
  if (!window.confirm(t('computers.reset_confirm'))) return;
  void run(async () => {
    await runtime?.reset();
  });
}

async function retry(): Promise<void> {
  windows.close('terminal');
  await run(async () => {
    const next = makeRuntime();
    const previous = runtime;
    runtime = next;
    await previous?.dispose();
    await next.boot();
  });
}

async function reboot(): Promise<void> {
  if (!window.confirm('Reboot Flaxia Computers?')) return;
  await run(async () => {
    await runtime?.shutdown();
    await retry();
  });
}

function setNotice(message: string): void {
  notice = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice = ''), 3200);
}

async function refreshStorage(): Promise<void> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    storage = { usage: estimate?.usage, quota: estimate?.quota };
  } catch {
    storage = {};
  }
}

async function copyDiagnostics(): Promise<void> {
  const report = [
    'Flaxia Computers diagnostics',
    `when: ${new Date().toISOString()}`,
    `user agent: ${navigator.userAgent}`,
    `CPUs: ${navigator.hardwareConcurrency ?? '?'} (guest ${COMPUTERS_CPUS})`,
    `memory: ${COMPUTERS_MEMORY_MIB} MiB`,
    `crossOriginIsolated: ${typeof crossOriginIsolated !== 'undefined' ? crossOriginIsolated : '?'}`,
    `support: ${support ? `${support.ok ? 'ok' : 'not ok'} (wasm ${support.wasm}, bigint ${support.bigint}, jspi ${support.jspi}${support.problems.length ? `: ${support.problems.join('; ')}` : ''})` : 'not checked'}`,
    `status: ${status.phase} ${status.message}`,
    `disk: ${computersDiskName(currentUser.id)}`,
    'log:',
    ...logs.slice(-40),
  ].join('\n');
  try {
    await navigator.clipboard.writeText(report);
    setNotice('Diagnostics copied.');
  } catch {
    logs = [...logs.slice(-199), report];
    openSystem('errors');
    setNotice('Clipboard refused; the diagnostics are in the log.');
  }
}

function onDesktopContext(e: MouseEvent): void {
  const target = e.target as HTMLElement;
  if (
    !(
      target === stage ||
      target.classList.contains('computers-desktop') ||
      target.classList.contains('xp-wallpaper') ||
      target.classList.contains('xp-desktop-icons')
    )
  )
    return;
  e.preventDefault();
  desktopMenu = { x: e.clientX, y: e.clientY };
}

function nextWallpaper(): void {
  const ids = ['bliss', 'azure', 'dusk', 'solid'] as const;
  const at = ids.indexOf(prefs.wallpaper);
  setPref('wallpaper', ids[(at + 1) % ids.length]);
}

// The desktop's icons: the pinned apps plus a fixed few.
const DESKTOP_IDS = ['terminal', 'firefox', 'minecraft', 'settings', 'docs', 'system'] as const;
const desktopApps = $derived(DESKTOP_IDS.map((id) => appById(id)).filter((a): a is App => !!a));

let selectedIcon = $state<string | null>(null);
</script>

<div
  class="computers-page xp-desktop"
  class:xp-no-motion={!prefs.animations}
  style:--xp-font-size="{prefs.fontSize}px"
>
  <!-- The power-on show: BIOS, then the XP splash, while the guest boots. -->
  {#if status.phase !== 'running' && status.phase !== 'stopped' && status.phase !== 'error' && status.phase !== 'unsupported' && status.phase !== 'idle'}
    <BootScreen {status} />
  {/if}
    <div class="computers-stage" bind:this={stage} oncontextmenu={onDesktopContext} role="application" aria-label="Flaxia Computers desktop">
      <!-- wland's windows live here; the wallpaper and the dimmer are ours -->
      <div class="xp-wallpaper" class:xp-wallpaper-blur={prefs.blur} style:background={wallpaperCss(prefs.wallpaper)} aria-hidden="true"></div>
      <div class="xp-dim" style:opacity={prefs.dim / 100} aria-hidden="true"></div>
      <div class="computers-desktop" bind:this={desktop}></div>

      <div class="xp-desktop-icons" aria-label="Desktop icons">
        {#each desktopApps as app (app.id)}
          <button
            type="button"
            class="xp-icon"
            class:selected={selectedIcon === app.id}
            disabled={!started}
            onclick={() => {
              selectedIcon = app.id;
              void launch(app);
            }}
            onkeydown={(e) => {
              if (e.key === 'Enter') void launch(app);
            }}
            title={app.desc}
          >
            <span class="xp-icon-image"><AppGlyph icon={app.icon} size={40} /></span>
            <span class="xp-icon-label">{app.title}</span>
          </button>
        {/each}
      </div>

      <!-- The page's own windows, in XP frames -->
      {#each Object.values(windows.windows) as w (w.id)}
        <WindowFrame id={w.id} {windows} area={area} getTileRect={taskTileRect} motion={prefs.animations}>
          {#snippet children()}
            {#if w.id === 'terminal'}
              <div class="computers-terminal-window">
                <div class="computers-terminal-tabs" role="tablist" aria-label="Terminal tabs">
                  {#each tabs.tabs as tab, i (tab.id)}
                    <span class="computers-terminal-tab" class:active={tab.id === tabs.active}>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={tab.id === tabs.active}
                        class="computers-terminal-tab-name"
                        onclick={() => {
                          tabs = selectTab(tabs, i + 1);
                          windows.restore('terminal');
                        }}>{tab.title}</button>
                      <button
                        type="button"
                        class="computers-terminal-tab-close"
                        aria-label={`Close ${tab.title}`}
                        onclick={() => void closeTerminalTab(tab.id)}>×</button>
                    </span>
                  {/each}
                  <button
                    type="button"
                    class="computers-terminal-tab-new"
                    aria-label="New terminal tab"
                    onclick={() => void openTerminalWindow()}>+</button>
                </div>
                <div class="computers-terminals">
                  {#each tabs.tabs as tab (tab.id)}
                    <TerminalView
                      {tab}
                      active={tab.id === tabs.active}
                      {runtime}
                      onerror={(message) => terminalFailed(tab.id, message)}
                    />
                  {/each}
                </div>
              </div>
            {:else if w.id === 'display'}
              <div class="xp-display-body-inner">
                {#if displayMode}
                  <canvas
                    bind:this={displayCanvas}
                    class="computers-display-canvas"
                    width={displayMode.width}
                    height={displayMode.height}
                  ></canvas>
                {:else}
                  <p class="xp-note">{t('computers.display_waiting')}</p>
                {/if}
              </div>
            {:else if w.id === 'logs'}
              <div class="xp-system">
                <div class="xp-system-tabs" role="tablist" aria-label="System">
                  {#each SYSTEM_TABS as tab (tab.id)}
                    <button
                      type="button"
                      role="tab"
                      class="xp-system-tab"
                      class:active={systemSection === tab.id}
                      aria-selected={systemSection === tab.id}
                      onclick={() => (systemSection = tab.id)}
                    >{tab.label}</button>
                  {/each}
                </div>
                <div class="xp-system-body" role="tabpanel">
                  {#if systemSection === 'status'}
                    <dl class="xp-system-facts">
                      <dt>State</dt><dd>{status.phase}{status.message ? `: ${status.message}` : ''}</dd>
                      <dt>Uptime</dt><dd>{fmtUptime(uptimeMs / 1000)}</dd>
                      <dt>CPUs</dt><dd>{COMPUTERS_CPUS} guest, {navigator.hardwareConcurrency ?? '?'} host threads</dd>
                      <dt>Memory</dt><dd>{COMPUTERS_MEMORY_MIB} MiB</dd>
                      <dt>Display</dt><dd>{displayMode ? `${displayMode.width}×${displayMode.height}` : `${COMPUTERS_DISPLAY_WIDTH}×${COMPUTERS_DISPLAY_HEIGHT} (idle)`}</dd>
                      <dt>Sound</dt><dd>{soundState ?? 'idle'}{soundPlaying ? ', playing' : ''}</dd>
                      <dt>Data disk</dt><dd>{computersDiskName(currentUser.id)} ({fmtBytes(COMPUTERS_DISK_BYTES)})</dd>
                    </dl>
                  {:else if systemSection === 'env'}
                    <dl class="xp-system-facts">
                      <dt>Browser</dt><dd class="xp-wrap">{navigator.userAgent}</dd>
                      <dt>Support</dt><dd>{support ? (support.ok ? 'ok' : 'not ok') : 'not checked'}</dd>
                      <dt>JSPI</dt><dd>{support ? String(support.jspi) : '?'}</dd>
                      <dt>Wasm</dt><dd>{support ? String(support.wasm) : '?'}</dd>
                      <dt>BigInt</dt><dd>{support ? String(support.bigint) : '?'}</dd>
                      <dt>Cross-origin isolated</dt><dd>{typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated ? 'yes' : 'no'}</dd>
                      <dt>Wisp</dt><dd class="xp-wrap">{computersWispServers(import.meta.env.VITE_COMPUTERS_WISP_SERVERS).join(', ')}</dd>
                      {#if support?.problems?.length}
                        <dt>Problems</dt><dd class="xp-wrap">{support.problems.join('; ')}</dd>
                      {/if}
                    </dl>
                  {:else if systemSection === 'errors'}
                    {#if errors.length === 0}
                      <p>No errors.</p>
                    {:else}
                      <ol class="computers-log-lines xp-error-lines">
                        {#each errors as line, index (index)}
                          <li>{line}</li>
                        {/each}
                      </ol>
                    {/if}
                  {:else}
                    {#if logs.length === 0}
                      <p>{t('computers.no_logs')}</p>
                    {:else}
                      <ol class="computers-log-lines">
                        {#each logs as line, index (index)}
                          <li>{line}</li>
                        {/each}
                      </ol>
                    {/if}
                  {/if}
                </div>
              </div>
            {:else if w.id === 'settings'}
              <SettingsApp facts={settingsFacts} {prefs} actions={settingsActions} section={settingsSection} onselect={(s) => (settingsSection = s)} />
            {:else if w.id === 'about'}
              <div class="xp-about">
                <p class="xp-about-mark"><Icon name="mark" size={48} /></p>
                <h3>Flaxia Computers</h3>
                <p>A Debian 13 PC in your Flaxia account, running on unkernel.</p>
                <dl>
                  <dt>Kernel</dt>
                  <dd>unkernel (Linux, WebAssembly)</dd>
                  <dt>Desktop</dt>
                  <dd>wland Wayland compositor + wterm</dd>
                  <dt>Shell</dt>
                  <dd>Svelte 5, XP.css, Flaxia</dd>
                  <dt>Disk</dt>
                  <dd>{computersDiskName(currentUser.id)}</dd>
                </dl>
                <p class="xp-note">
                  Flaxia Computers is AGPL-3.0-only. unkernel's SDK is MIT and its kernel GPL-2.0-only; wland is MPL-2.0
                  AND MIT. Debian packages keep their own licenses.
                </p>
                <p><a href="https://unkernel.dev" target="_blank" rel="noreferrer">unkernel.dev</a> · <a href="https://flaxia.app" target="_blank" rel="noreferrer">flaxia.app</a></p>
              </div>
            {:else if w.id === 'taskmanager'}
              <TaskManager
                guest={taskGuest}
                apps={taskApps}
                machine={taskMachine}
                onendtask={endTask}
                onswitchto={switchToTask}
                onkill={(pid) => void runtime?.kernel?.exec('kill', ['-TERM', String(pid)], { user: 'user', timeout: 10_000 })}
                onclose={() => windows.close('taskmanager')}
              />
            {/if}
          {/snippet}
          {#snippet footer()}
            {#if w.id === 'terminal'}
              <p>Debian 13 · kwtty</p>
            {:else if w.id === 'display'}
              <p>{t('computers.display')} · X11 · Minecraft {t('computers.minecraft_version')}</p>
            {:else if w.id === 'logs'}
              <p>{logs.length} lines</p>
            {:else if w.id === 'settings'}
              <p>{status.phase === 'running' ? 'Connected' : status.phase}</p>
            {:else if w.id === 'about'}
              <p>Flaxia Computers · v1</p>
            {:else if w.id === 'taskmanager'}
              <p>Task Manager</p>
            {/if}
          {/snippet}
        </WindowFrame>
      {/each}

      {#if desktopMenu}
        <DesktopMenu
          x={desktopMenu.x}
          y={desktopMenu.y}
          onclose={() => (desktopMenu = null)}
          onterminal={() => void openTerminalWindow()}
          onsettings={() => openSettings('display')}
          onwallpaper={nextWallpaper}
          onrefresh={() => {
            syncWindows();
            void refreshStorage();
          }}
          onabout={() => windows.open('about', area())}
        />
      {/if}
    </div>

    <StartMenu
      open={startOpen}
      view={startView}
      username={currentUser.username}
      pinned={pinnedApps}
      groups={launcherGroups}
      running={appRunning}
      started={started}
      onlaunch={(app) => void launch(app)}
      onview={(view) => (startView = view)}
      onsettings={() => {
        startOpen = false;
        openSettings();
      }}
      ontaskmanager={() => {
        startOpen = false;
        openTaskManager();
      }}
      onpoweroff={() => void powerOff()}
      onreset={reset}
      onclose={() => (startOpen = false)}
    />

    <Taskbar
      items={taskItems}
      pinned={pinnedTiles}
      startOpen={startOpen}
      started={started}
      booting={status.phase === 'checking' || status.phase === 'booting' || status.phase === 'starting'}
      bootProgress={status.progress ?? null}
      bootMessage={status.message}
      bootError={status.phase === 'error' || status.phase === 'unsupported'}
      sound={{ state: soundState, playing: soundPlaying }}
      network={started}
      {clock}
      autoHide={prefs.taskbarAutoHide}
      {maximized}
      onstart={() => {
        startOpen = !startOpen;
        if (startOpen) startView = 'main';
      }}
      onlaunch={launchById}
      onactivate={activateItem}
      onminimize={minimizeItem}
      onclose={closeItem}
      onrestore={activateItem}
      onmaximize={maximizeItem}
      ontile={tileItem}
      ontray={(id) => {
        if (id === 'logs') openSystem('log');
        else if (id === 'sound') enableSound();
        else if (id === 'network') openSettings('network');
        else if (id === 'power') void powerOff();
      }}
    />

    {#if status.phase === 'error' || status.phase === 'unsupported' || status.phase === 'stopped'}
      <div class="xp-boot-toast xp-boot window" role="status">
        <div class="title-bar">
          <div class="title-bar-text">{t('computers.title')}</div>
        </div>
        <div class="window-body xp-boot-toast-body">
          <Icon name={status.phase === 'error' ? 'warning' : 'monitor'} size={24} />
          <div>
            <strong>{status.phase === 'unsupported' ? t('computers.unsupported_title') : t('computers.status_title')}</strong>
            <p>{status.message || t('computers.starting')}</p>
            {#if status.phase === 'unsupported'}<p class="xp-note">{t('computers.unsupported_body')}</p>{/if}
            {#if status.phase === 'error' || status.phase === 'unsupported' || status.phase === 'stopped'}
              <button type="button" onclick={() => void retry()} disabled={busy}>{t('computers.retry')}</button>
            {/if}
          </div>
        </div>
      </div>
    {/if}

    {#if appStatus || actionError || notice}
      <div class="xp-toast" role="status" class:xp-toast-error={!!actionError}>
        {actionError || appStatus || notice}
      </div>
    {/if}

    {#if prefixArmed}
      <div class="xp-prefix-hint" role="status">Ctrl-A …</div>
    {/if}
  </div>

<style>
  .computers-page.xp-desktop {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100vh;
    min-height: 600px;
    min-width: 0;
    overflow: hidden;
    color: #000;
    color-scheme: light;
    font-family: "Pixelated MS Sans Serif", Tahoma, sans-serif;
    font-size: var(--xp-font-size, 13px);
  }

  .computers-stage {
    position: relative;
    flex: 1;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
  }

  .xp-wallpaper {
    position: absolute;
    inset: -8px;
    z-index: 0;
    background-size: cover;
    background-position: center;
    transition: background 0.3s ease-out;
  }

  .xp-wallpaper.xp-wallpaper-blur {
    filter: blur(7px);
  }

  .xp-dim {
    position: absolute;
    inset: 0;
    z-index: 1;
    background: #000;
    pointer-events: none;
    transition: opacity 0.2s ease-out;
  }

  .computers-desktop {
    position: absolute;
    inset: 0;
    z-index: 2;
    overflow: hidden;
    background: transparent;
  }

  .xp-desktop-icons {
    position: absolute;
    top: 12px;
    left: 12px;
    z-index: 3;
    display: grid;
    grid-template-columns: repeat(auto-fill, 84px);
    grid-auto-rows: min-content;
    gap: 10px;
    max-height: calc(100% - 24px);
    align-content: start;
  }

  .xp-icon {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    width: 84px;
    padding: 4px;
    border: 1px dotted transparent;
    background: transparent;
    color: #fff;
    font: inherit;
    font-size: 11px;
    text-shadow: 1px 1px 2px #000;
    cursor: default;
    user-select: none;
  }

  .xp-icon:hover:not(:disabled),
  .xp-icon.selected {
    border-color: rgba(255, 255, 255, 0.6);
    background: rgba(20, 60, 130, 0.35);
  }

  .xp-icon:disabled {
    opacity: 0.6;
  }

  .xp-icon-image {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    color: #fff;
    filter: drop-shadow(1px 1px 1px rgba(0, 0, 0, 0.65));
  }

  .xp-icon-label {
    max-width: 78px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .computers-terminal-window {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .computers-terminal-tabs {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    padding: 2px 4px 0;
    background: #d4d0c8;
    border-bottom: 1px solid #808080;
    overflow-x: auto;
  }

  .computers-terminal-tab {
    display: flex;
    align-items: center;
    border: 1px solid #808080;
    border-bottom: none;
    border-radius: 3px 3px 0 0;
    background: #ece9d8;
    font-size: 11px;
    white-space: nowrap;
  }

  .computers-terminal-tab.active {
    background: #fff;
  }

  .computers-terminal-tab-name,
  .computers-terminal-tab-close,
  .computers-terminal-tab-new {
    border: 0;
    background: none;
    padding: 2px 6px;
    font: inherit;
    cursor: pointer;
  }

  .computers-terminal-tab-close,
  .computers-terminal-tab-new {
    padding: 2px 4px;
  }

  .computers-terminals {
    flex: 1;
    min-height: 0;
    display: grid;
    background: #000;
  }

  .xp-display-body-inner {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 0;
    padding: 0;
    background: #000;
    overflow: hidden;
  }

  .xp-system {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: #fff;
  }

  .xp-system-tabs {
    display: flex;
    flex: none;
    gap: 2px;
    padding: 3px 3px 0;
    border-bottom: 1px solid #919b9c;
    background: #ece9d8;
  }

  .xp-system-tab {
    border: 1px solid #919b9c;
    border-bottom: 0;
    border-radius: 3px 3px 0 0;
    padding: 3px 9px;
    background: #f1efe2;
    color: #000;
    font: inherit;
    font-size: 11px;
    cursor: default;
  }

  .xp-system-tab.active {
    position: relative;
    top: 1px;
    background: #fff;
    font-weight: 700;
  }

  .xp-system-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 8px;
    font-size: 11px;
  }

  .xp-system-facts {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 3px 12px;
    margin: 0;
  }

  .xp-system-facts dt {
    font-weight: 700;
  }

  .xp-system-facts dd {
    margin: 0;
    min-width: 0;
  }

  .xp-wrap {
    overflow-wrap: anywhere;
  }

  .xp-error-lines li {
    color: #900;
  }

  .computers-log-lines {
    margin: 0;
    padding-left: 18px;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 11px;
  }

  .xp-note {
    color: #555;
  }

  .xp-about {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 14px 18px;
    background: #fff;
  }

  .xp-about h3 {
    margin: 6px 0;
    font-size: 17px;
  }

  .xp-about p {
    margin: 6px 0;
  }

  .xp-about-mark {
    text-align: center;
  }

  .xp-about dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 3px 12px;
    margin: 10px 0;
    font-size: 12px;
  }

  .xp-about dt {
    font-weight: 700;
  }

  .xp-about dd {
    margin: 0;
  }

  .xp-boot-toast {
    position: absolute;
    top: 50%;
    left: 50%;
    z-index: 20;
    width: min(420px, 90%);
    transform: translate(-50%, -50%);
    background: #ece9d8;
    padding: 3px;
    box-shadow: 2px 3px 12px rgba(0, 0, 0, 0.35);
  }

  .xp-boot-toast-body {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    min-height: 96px;
    padding: 10px;
  }

  .xp-boot-toast-body p {
    margin: 6px 0 0;
    font-size: 12px;
  }

  .xp-boot-toast-body button {
    margin-top: 8px;
  }

  .xp-toast {
    position: absolute;
    right: 10px;
    bottom: 42px;
    z-index: 55;
    max-width: min(420px, 90%);
    padding: 6px 10px;
    border: 1px solid #7a6e49;
    background: #ffffe1;
    color: #000;
    font-size: 12px;
    box-shadow: 2px 2px 6px rgba(0, 0, 0, 0.3);
    animation: toast-in 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
  }

  .xp-toast.xp-toast-error {
    border-color: #c00;
    background: #fff0f0;
    color: #900;
  }

  @keyframes toast-in {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }

  .xp-prefix-hint {
    position: absolute;
    bottom: 42px;
    left: 50%;
    z-index: 55;
    padding: 3px 10px;
    border: 1px solid #1c4a9c;
    border-radius: 3px;
    background: #245edb;
    color: #fff;
    font-size: 11px;
    transform: translateX(-50%);
  }

  @media (prefers-reduced-motion: reduce) {
    .xp-wallpaper,
    .xp-dim {
      transition: none;
    }
    .xp-toast {
      animation: none;
    }
  }
</style>
