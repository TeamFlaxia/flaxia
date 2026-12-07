// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// System: opened on the section it last showed, or brought to the front; it
// works whatever the system's state. Its name, chrome icon and key are its
// window's.
import { pageHost } from '../page-host.ts';
import type { AppMeta, PageApp } from '../types.ts';

const chrome =
  (path: string) =>
  ({ size = 13 }: { size?: number }) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;

const ActivityIcon = chrome('<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>');

/** The System window's descriptor, and this page app's. */
const SYSTEM: AppMeta = { id: 'system', title: 'System', glyph: ActivityIcon, cmd: 'system' };

export default {
  kind: 'page',
  ...SYSTEM,
  desc: 'The state, the boot, the environment, the kernel log and errors',
  win: 'system',
  // A pulse line in a rounded frame.
  icon: {
    svg: '<path fill-rule="evenodd" d="M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 2v6.2h3.1l1.9-4.6a1 1 0 0 1 1.86.02l2.97 7.92 1.24-2.72a1 1 0 0 1 .91-.62H19V5H5Zm14 8.2h-2.38l-1.95 4.3a1 1 0 0 1-1.85-.06l-2.88-7.7-1.21 2.94a1 1 0 0 1-.93.62H5V19h14v-5.8Z"/>',
  },
  colors: ['#52525b', '#18181b'],
  open: () => pageHost().openSystem(),
} satisfies PageApp;
