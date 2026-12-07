// SPDX-License-Identifier: AGPL-3.0-only
// Ported from unkernel's Launcher (web/src/components/Launcher.tsx, MIT,
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>).
// Flaxia Computers: the launcher's model, pure and without a DOM: what a
// search matches, the entries the grid shows (inline apps, then folders),
// what a folder holds, where an arrow key goes, and the ids of the options.

import type { App, Group } from '../apps/types.ts';

/** One cell of the launcher's grid: an app, or a group's folder. */
export type LauncherEntry = { kind: 'app'; app: App } | { kind: 'folder'; group: Group; apps: App[] };

/** The apps of a group the launcher lists (a hidden app is left out). */
function listed(group: Group): App[] {
  return group.apps.filter((app) => !app.hidden);
}

/**
 * Whether an app matches a search: its title, id, description or group,
 * case-insensitively (unkernel's matches()). An empty query matches every app.
 */
export function matches(app: App, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${app.title} ${app.id} ${app.desc} ${app.group}`.toLowerCase().includes(q);
}

/** A folder's apps: those the launcher lists, and those `query` matches. */
export function folderApps(group: Group, query = ''): App[] {
  return listed(group).filter((app) => matches(app, query));
}

/**
 * The grid's entries, in order: every inline group's matching apps at the top
 * level, then one folder per non-inline group with matches (a folder holds
 * only the apps that match). Groups with nothing to show are left out.
 */
export function flatten(groups: Group[], query = ''): LauncherEntry[] {
  const apps: LauncherEntry[] = [];
  const folders: LauncherEntry[] = [];
  for (const group of groups) {
    const found = folderApps(group, query);
    if (!found.length) continue;
    if (group.inline) apps.push(...found.map((app): LauncherEntry => ({ kind: 'app', app })));
    else folders.push({ kind: 'folder', group, apps: found });
  }
  return [...apps, ...folders];
}

/**
 * The index after an arrow key in a row-major grid of `count` cells and
 * `columns` columns: left and right step through the list, clamped at its
 * ends; up and down go to the nearest cell of the row above or below (the
 * last row may be short), and stay put when there is no such row.
 */
export function nextIndex(index: number, key: string, columns: number, count: number): number {
  if (count <= 0) return 0;
  const i = Math.max(0, Math.min(Number.isFinite(index) ? Math.trunc(index) : 0, count - 1));
  const cols = Math.max(1, Number.isFinite(columns) ? Math.floor(columns) : 1);
  switch (key) {
    case 'ArrowLeft':
      return Math.max(0, i - 1);
    case 'ArrowRight':
      return Math.min(count - 1, i + 1);
    case 'ArrowUp':
      return i - cols >= 0 ? i - cols : i;
    case 'ArrowDown':
      if (i + cols < count) return i + cols;
      // The next row is short (or missing): its last cell is the nearest one.
      return Math.floor(i / cols) < Math.floor((count - 1) / cols) ? count - 1 : i;
    default:
      return i;
  }
}

/** The DOM id of an app's or a group's cell (the grid's aria-activedescendant). */
export function optId(item: App | Group): string {
  return 'apps' in item ? `launcher-folder-${item.id}` : `launcher-app-${item.id}`;
}

/** The DOM id of a grid entry's cell. */
export function entryId(entry: LauncherEntry): string {
  return entry.kind === 'folder' ? optId(entry.group) : optId(entry.app);
}
