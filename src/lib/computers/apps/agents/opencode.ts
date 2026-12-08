// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// OpenCode: the AI coding agent in a terminal. The Debian desktop data disk
// (Settings, Storage) has it preinstalled at /usr/local/bin/opencode; on any
// other image the kw layer's shim /usr/lib/kw/bin/opencode installs it into
// ~/.local/bin on its first call and runs it (.agents/kernel/guest.md,
// Shims), so this app only runs `opencode`.
import type { TerminalApp } from '../types.ts';

export default {
  id: 'opencode',
  title: 'OpenCode',
  desc: 'An AI coding agent in the terminal, preinstalled on the desktop disk',
  // A terminal window with a prompt.
  icon: {
    svg: '<path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm3 5L4.6 11.4 7 13.8l1.4-1.4-1-1 1-1L7 9Zm3 5h6v2h-6v-2Z"/>',
  },
  colors: ['#0ea5e9', '#082f49'],
  needs: { net: true },
  // The shim is on both distros; nothing to install first.
  packages: { alpine: [], debian: [] },
  terminal: 'window',
  commands: ['opencode'],
} satisfies TerminalApp;
