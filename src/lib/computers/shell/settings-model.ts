// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Flaxia
// Flaxia Computers Settings: the section list and the data the Settings app
// shows. Ported from unkernel's web/src/components/Settings.tsx (MIT,
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>), with Flaxia's facts in
// place of the VM options: Flaxia Computers boots one fixed machine.

import type { ComputersIconName } from './icons.ts';
import type { ShellPrefs } from './prefs.ts';

export type SettingsSectionId =
  | 'machine'
  | 'storage'
  | 'network'
  | 'display'
  | 'desktop'
  | 'keys'
  | 'session'
  | 'about';

export interface SettingsSection {
  id: SettingsSectionId;
  title: string;
  icon: ComputersIconName;
  desc: string;
}

/** The rail's sections, in the order the arrows move through them. */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    id: 'machine',
    title: 'Machine',
    icon: 'mem',
    desc: 'The virtual machine and the kernel. Flaxia Computers boots one fixed machine.',
  },
  {
    id: 'storage',
    title: 'Storage',
    icon: 'disk',
    desc: 'The data disk: /data and your changes to the root, kept in this browser.',
  },
  {
    id: 'network',
    title: 'Network',
    icon: 'preview',
    desc: "The guest's internet through Wisp, and the hosts the page answers itself.",
  },
  {
    id: 'display',
    title: 'Display and sound',
    icon: 'display',
    desc: "The guest's display and sound, and the terminal's font size.",
  },
  {
    id: 'desktop',
    title: 'Desktop',
    icon: 'wallpaper',
    desc: 'The wallpaper, its dim and blur, the taskbar and the animations. Applied at once.',
  },
  {
    id: 'keys',
    title: 'Keyboard',
    icon: 'keys',
    desc: 'Shortcuts work anywhere: the prefix, then a key.',
  },
  {
    id: 'session',
    title: 'Session',
    icon: 'pause',
    desc: 'The running PC: power it off, restart it or reset it.',
  },
  {
    id: 'about',
    title: 'About',
    icon: 'triangle',
    desc: 'Flaxia Computers: the build, the credits and the licenses.',
  },
];

/** Everything the Settings app reports about the running PC, filled by its host. */
export interface SettingsFacts {
  /** The runtime's boot phase (idle, booting, running, ...). */
  phase: string;
  /** What the phase is doing, in a few words. */
  message: string;
  cpus: number;
  memoryMiB: number;
  /** The account data disk's store name. */
  diskName: string;
  diskBytes: number;
  display: { width: number; height: number; mode: { width: number; height: number } | null };
  audio: { state?: string; playing: boolean };
  wispServers: readonly string[];
  /** Hosts the page answers itself, and where from. */
  netRoutes: Readonly<Record<string, string>>;
  support: {
    ok: boolean;
    problems: readonly string[];
    jspi: boolean;
    crossOriginIsolated: boolean;
  };
  /** navigator.storage.estimate(), when the browser reports one. */
  storage: { usage?: number; quota?: number };
  uptimeMs: number;
}

/** What the Settings app can do to the PC, wired by its host. */
export interface SettingsActions {
  openLogs(): void;
  openDisplay(): void;
  enableSound(): void;
  powerOff(): void;
  retry(): void;
  reset(): void | Promise<void>;
  installDesktop(): void | Promise<void>;
  openTerminal(command?: string): void;
  refreshStorage(): Promise<void>;
  setPref<K extends keyof ShellPrefs>(key: K, value: ShellPrefs[K]): void;
  onclose(): void;
}

/** The facts with nothing reported yet, for a Settings window opened before a PC runs. */
export function defaultSettingsFacts(): SettingsFacts {
  return {
    phase: 'idle',
    message: '',
    cpus: 0,
    memoryMiB: 0,
    diskName: '',
    diskBytes: 0,
    display: { width: 0, height: 0, mode: null },
    audio: { playing: false },
    wispServers: [],
    netRoutes: {},
    support: { ok: false, problems: [], jspi: false, crossOriginIsolated: false },
    storage: {},
    uptimeMs: 0,
  };
}

/** The section at `index`, wrapping in both directions. */
export function sectionAt(index: number): SettingsSection {
  const n = SETTINGS_SECTIONS.length;
  return SETTINGS_SECTIONS[((Math.trunc(index) % n) + n) % n]!;
}

/** The keys the rail handles: the arrows (which wrap), Home and End. */
export type SectionNavKey = 'ArrowUp' | 'ArrowDown' | 'Home' | 'End';

/** The section `key` moves to from `current`: the arrows wrap, Home and End stop at the ends. */
export function nextSection(current: SettingsSectionId, key: SectionNavKey): SettingsSectionId {
  if (key === 'Home') return SETTINGS_SECTIONS[0]!.id;
  if (key === 'End') return SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1]!.id;
  const index = SETTINGS_SECTIONS.findIndex((s) => s.id === current);
  const at = Math.max(index, 0);
  return sectionAt(key === 'ArrowUp' ? at - 1 : at + 1).id;
}
