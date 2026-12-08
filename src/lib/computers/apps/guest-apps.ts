// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The apps installed in the guest, read from its own desktop entries: the
// .desktop files of the XDG data dirs, in their order (the user's, then
// /usr/local/share, then /usr/share), skipping an entry whose TryExec is not
// installed. desktop-file.ts parses them; this file turns each into a
// launcher app and buckets them into folders by their Categories.
//
// - One vm.exec() of APPS_SH reads them.
// - Each entry becomes a TerminalApp: its Exec is the command, and an entry
//   that wants a terminal (Terminal=true) gets a Terminal window of its own.
// - TerminalApp has no Categories, so appOf() returns a GuestApp: still a
//   TerminalApp, plus the entry's Categories for groupsFromApps().
// - No icon: Icon= is a theme name, which the launcher cannot draw without
//   the guest's icon reader, so it falls back to the title's first letter.
import type { KernelHandle } from 'unkernel/web';
import { type DesktopEntry, FILE_SEP, parseDesktopFiles } from './desktop-file.ts';
import { defineGroup, type Group, type TerminalApp } from './types.ts';

/** The desktop files, with the path and contents desktop-file.ts parses. */
const APPS_SH = `for d in "\${XDG_DATA_HOME:-$HOME/.local/share}/applications" /usr/local/share/applications /usr/share/applications; do
	[ -d "$d" ] || continue
	for f in "$d"/*.desktop; do
		[ -f "$f" ] || continue
		t=$(sed -n 's/^TryExec=//p' "$f" | head -n 1)
		[ -z "$t" ] || command -v "$t" >/dev/null 2>&1 || continue
		printf '${FILE_SEP}%s\\n' "$f"
		cat "$f"
	done
done`;

/** A guest app: a TerminalApp that keeps its entry's Categories, for groupsFromApps(). */
export interface GuestApp extends TerminalApp {
  categories: string[];
}

/** The launcher app of a desktop entry. */
export function appOf(entry: DesktopEntry): GuestApp {
  return {
    id: entry.id,
    title: entry.name,
    desc: entry.comment ?? '',
    commands: [entry.exec],
    packages: { debian: [] },
    // A GUI app (not a terminal one) opens a Wayland window: the runtime starts the relay and gives it the session.
    needs: entry.terminal ? undefined : { wayland: true },
    terminal: entry.terminal ? 'window' : undefined,
    waylandIds: entry.startupWMClass ? [entry.startupWMClass] : undefined,
    categories: entry.categories,
  };
}

/** Read the guest's installed desktop entries as launcher apps. */
export async function readGuestApps(vm: KernelHandle): Promise<GuestApp[]> {
  const r = await vm.exec('/bin/sh', ['-c', APPS_SH], {
    timeout: 15_000,
    signal: AbortSignal.timeout(30_000),
    maxBuffer: 8 * 1024 * 1024,
  });
  return parseDesktopFiles(r.stdout).map(appOf);
}

/** A launcher folder's name and title. */
interface GroupMeta {
  id: string;
  title: string;
}

/** The launcher folders guest apps are bucketed into, in this order. */
const GROUP_META: GroupMeta[] = [
  { id: 'net', title: 'Internet' },
  { id: 'dev', title: 'Development' },
  { id: 'game', title: 'Games' },
  { id: 'media', title: 'Media' },
  { id: 'graphics', title: 'Graphics' },
  { id: 'office', title: 'Office' },
  { id: 'tools', title: 'Tools' },
  { id: 'other', title: 'Other' },
];

/** A desktop Category (its main one) and the folder it belongs to. */
const CATEGORY_GROUP: readonly (readonly [string, string])[] = [
  ['Network', 'net'],
  ['WebBrowser', 'net'],
  ['Email', 'net'],
  ['InstantMessaging', 'net'],
  ['Chat', 'net'],
  ['Development', 'dev'],
  ['Game', 'game'],
  ['AudioVideo', 'media'],
  ['Audio', 'media'],
  ['Video', 'media'],
  ['Graphics', 'graphics'],
  ['Office', 'office'],
  ['Utility', 'tools'],
  ['System', 'tools'],
  ['Settings', 'tools'],
];

/** The folder of an entry's Categories: its first known one, else "other". */
function groupOf(categories: readonly string[]): string {
  for (const category of categories) {
    const match = CATEGORY_GROUP.find(([known]) => known === category);
    if (match) return match[1];
  }
  return 'other';
}

/** The guest apps as launcher groups, in GROUP_META's order, without the empty ones. */
export function groupsFromApps(apps: TerminalApp[]): Group[] {
  const groups: Group[] = [];
  for (const meta of GROUP_META) {
    const own = apps.filter((app) => groupOf((app as GuestApp).categories ?? []) === meta.id);
    if (own.length) groups.push(defineGroup(meta, own));
  }
  return groups;
}
