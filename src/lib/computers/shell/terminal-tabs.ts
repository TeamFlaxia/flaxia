// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Flaxia Computers: the Terminal window's tabs, one terminal session each
// (terminal.ts, runtime.ts openTerminal(id, ...)). Pure: the page keeps the
// state in $state and the runtime keeps the sessions.
export interface TerminalTab {
  /** Stable across the tab's life (a session is keyed by it; a closed id is not reused). */
  id: string;
  /** What the tab strip shows: the command's first word, or "Terminal". */
  title: string;
  /** The command the session runs (none: a login shell). */
  command?: string;
}

export interface TerminalTabs {
  tabs: TerminalTab[];
  /** The tab shown, or null. */
  active: string | null;
  /** The next tab's number (ids are t1, t2, ...). */
  next: number;
}

export const noTabs: TerminalTabs = { tabs: [], active: null, next: 1 };

/** A new tab, active. */
export function openTab(s: TerminalTabs, command?: string): TerminalTabs {
  const id = `t${s.next}`;
  const title = command?.trim().split(/\s+/)[0] || 'Terminal';
  return { tabs: [...s.tabs, { id, title, command }], active: id, next: s.next + 1 };
}

/** The tab n (1-based, as the keyboard's digits) active; the same state when there is none. */
export function selectTab(s: TerminalTabs, n: number): TerminalTabs {
  const tab = s.tabs[n - 1];
  return tab && tab.id !== s.active ? { ...s, active: tab.id } : s;
}

/** Close a tab: the one before it becomes active, else the one after. */
export function closeTab(s: TerminalTabs, id: string): TerminalTabs {
  const i = s.tabs.findIndex((t) => t.id === id);
  if (i < 0) return s;
  const tabs = s.tabs.filter((t) => t.id !== id);
  if (s.active !== id) return { ...s, tabs };
  return { ...s, tabs, active: (tabs[i - 1] ?? tabs[i])?.id ?? null };
}
