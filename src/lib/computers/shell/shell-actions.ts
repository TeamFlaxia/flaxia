// Flaxia Computers: the keyboard shortcuts' actions, bound to the shell.
//
// keys.ts is the port of unkernel's key table; it runs a `ShellActions`
// object. This module is the one place that binds it to what Flaxia
// Computers can do: open the page's windows, the launcher, the display, the
// terminal, and snap the focused page window.

import type { ShellActions } from './keys.ts';
import type { Arrow } from './snap.ts';

/** What the page offers the shortcut table. */
export interface ShellActionHost {
  openConsole(): void;
  newTab(): void;
  newWindow(): void;
  closeTab(): void;
  openSystem(section?: string): void;
  openSettings(section?: string): void;
  openStorage(): void;
  openEnv(): void;
  openLog(): void;
  openErrors(): void;
  openKeys(): void;
  toggleDisplay(): void;
  toggleWayland(): void;
  toggleLauncher(): void;
  togglePreview(): void;
  copyDiagnostics(): void;
  reboot(): void;
  suspend(): void;
  openAbout(): void;
  snap(arrow: Arrow): void;
  selectTerminal(n: number): void;
}

/** The key table's actions for this shell. */
export function shellActions(host: ShellActionHost): ShellActions {
  return {
    console: () => host.openConsole(),
    newTab: () => host.newTab(),
    newWindow: () => host.newWindow(),
    closeTab: () => host.closeTab(),
    system: () => host.openSystem('status'),
    settings: () => host.openSettings(),
    storage: () => host.openStorage(),
    env: () => host.openEnv(),
    log: () => host.openLog(),
    errors: () => host.openErrors(),
    keys: () => host.openKeys(),
    display: () => host.toggleDisplay(),
    wayland: () => host.toggleWayland(),
    launcher: () => host.toggleLauncher(),
    preview: () => host.togglePreview(),
    copyDiagnostics: () => host.copyDiagnostics(),
    reboot: () => host.reboot(),
    suspend: () => host.suspend(),
    about: () => host.openAbout(),
    snapLeft: () => host.snap('left'),
    snapRight: () => host.snap('right'),
    snapUp: () => host.snap('up'),
    snapDown: () => host.snap('down'),
    selectTerminal: (n) => host.selectTerminal(n),
  };
}
