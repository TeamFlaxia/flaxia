// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Terminal: a new terminal tab (its own shell) in the Terminal window that
// last had the focus. Its name and chrome icon are the Terminal window's.
import { pageHost } from '../page-host.ts';
import type { AppMeta, PageApp } from '../types.ts';

const chrome =
  (path: string) =>
  ({ size = 13 }: { size?: number }) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;

const PromptIcon = chrome('<path d="m5 7 5 5-5 5M12.5 17H19"/>');

/** The Terminal window's descriptor, and this page app's. */
const TERMINAL: AppMeta = { id: 'terminal', title: 'Terminal', glyph: PromptIcon };

export default {
  kind: 'page',
  ...TERMINAL,
  desc: 'A new terminal tab with its own shell',
  // A prompt, as the Dock's terminal tiles show it.
  icon: {
    svg: '<path d="m5.5 7 5 5-5 5M12.5 17.5H19" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  colors: ['#3f3f46', '#000000'],
  open: () => pageHost().openTerminal(),
} satisfies PageApp;
