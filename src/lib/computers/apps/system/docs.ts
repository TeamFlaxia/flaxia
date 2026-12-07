// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Docs: the documentation in a window, opened or brought to the front; it
// works whatever the system's state. Pinned in the Dock by default. Its
// name and chrome icon are its window's.
import { pageHost } from '../page-host.ts';
import type { AppMeta, PageApp } from '../types.ts';

const chrome =
  (path: string) =>
  ({ size = 13 }: { size?: number }) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;

const DocsIcon = chrome(
  '<path d="M12 6.5C10.3 5 7.9 4.5 3.5 4.5v14c4.4 0 6.8.5 8.5 2 1.7-1.5 4.1-2 8.5-2v-14c-4.4 0-6.8.5-8.5 2ZM12 6.5v14"/>',
);

/** The Docs window's descriptor, and this page app's. */
const DOCS: AppMeta = { id: 'docs', title: 'Docs', glyph: DocsIcon };

export default {
  kind: 'page',
  ...DOCS,
  desc: "unkernel's documentation: the SDK, the guest, the page",
  win: 'docs',
  // An open book.
  icon: {
    svg: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 6.5C10.3 5 7.9 4.5 3.5 4.5v14c4.4 0 6.8.5 8.5 2 1.7-1.5 4.1-2 8.5-2v-14c-4.4 0-6.8.5-8.5 2ZM12 6.5v14"/>',
  },
  colors: ['#52525b', '#18181b'],
  open: () => pageHost().openDocs(),
} satisfies PageApp;
