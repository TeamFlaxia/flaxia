// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Settings: opened on the section it last showed, or brought to the front;
// it works whatever the system's state. Its name, chrome icon and key are
// its window's.
import { pageHost } from '../page-host.ts';
import type { AppMeta, PageApp } from '../types.ts';

const chrome =
  (path: string) =>
  ({ size = 13 }: { size?: number }) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;

const SysIcon = chrome(
  '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2.5"/><path d="M18.5 12H21M12 18.5V21M5.5 12H3M12 5.5V3M16.6 16.6l1.8 1.8M7.4 16.6l-1.8 1.8M7.4 7.4 5.6 5.6M16.6 7.4l1.8-1.8"/>',
);

/** The Settings window's descriptor, and this page app's. */
const SETTINGS: AppMeta = { id: 'settings', title: 'Settings', glyph: SysIcon, cmd: 'settings' };

export default {
  kind: 'page',
  ...SETTINGS,
  desc: 'Machine, distro, storage, network, display and sound, serial ports, Bluetooth, session, keyboard',
  win: 'settings',
  // A gear, generated: eight teeth on r 8.6 to 11.2, a 3.6 hole.
  icon: {
    svg: '<path fill-rule="evenodd" d="M9.93 3.65 10.16.95h3.68l.23 2.7a8.6 8.6 0 0 1 2.37.98l2.07-1.74 2.6 2.6-1.74 2.07a8.6 8.6 0 0 1 .98 2.37l2.7.23v3.68l-2.7.23a8.6 8.6 0 0 1-.98 2.37l1.74 2.07-2.6 2.6-2.07-1.74a8.6 8.6 0 0 1-2.37.98l-.23 2.7h-3.68l-.23-2.7a8.6 8.6 0 0 1-2.37-.98l-2.07 1.74-2.6-2.6 1.74-2.07a8.6 8.6 0 0 1-.98-2.37l-2.7-.23v-3.68l2.7-.23a8.6 8.6 0 0 1 .98-2.37L2.89 5.49l2.6-2.6 2.07 1.74a8.6 8.6 0 0 1 2.37-.98ZM12 8.4a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2Z"/>',
  },
  colors: ['#52525b', '#18181b'],
  open: () => pageHost().openSettings(),
} satisfies PageApp;
