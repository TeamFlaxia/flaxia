// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Parse freedesktop.org desktop entries, as the launcher reads them from the
// guest's installed /usr/share/applications/*.desktop files: one entry per
// file, its [Desktop Entry] group. Only what the launcher shows or needs to
// start an app is kept; a file that is not a runnable application (a link, a
// directory, Hidden=true, NoDisplay=true, no Name) yields nothing.
//
// Values follow the specification: keys are "Key=Value" with spaces around
// the key and the value trimmed, comments start with #, strings escape \s
// (space), \n, \t, \r and \\, and Exec's field codes (%f, %F, %u, %U, %i) are
// dropped for an app started without a file argument (%c is the name, %k the
// file's path, %% a percent sign).

/** One installed application. */
export interface DesktopEntry {
  /** The desktop file id: its name under applications/, without .desktop. */
  id: string;
  /** The file's path in the guest. */
  path: string;
  name: string;
  comment?: string;
  /** Exec with the field codes expanded or dropped, for a shell or argv split. */
  exec: string;
  /** Exec split into arguments (quotes and backslashes handled). */
  argv: string[];
  icon?: string;
  /** Terminal=true: it runs in a terminal window. */
  terminal: boolean;
  /** StartupWMClass: the app id its window may carry. */
  startupWMClass?: string;
  categories: string[];
}

/** The record separator before each file's path and contents (see the shell reader). */
export const FILE_SEP = '\x1e';

/**
 * Parse the stream the guest prints: for each desktop file, FILE_SEP, its
 * path, a newline, then the file's contents. Entries keep the order of the
 * stream, and a later file with an earlier file's id is dropped (the XDG
 * data dir order decides which one is installed).
 */
export function parseDesktopFiles(stream: string): DesktopEntry[] {
  const seen = new Set<string>();
  const out: DesktopEntry[] = [];
  for (const record of stream.split(FILE_SEP)) {
    if (!record) continue;
    const nl = record.indexOf('\n');
    if (nl < 0) continue;
    const path = record.slice(0, nl).trim();
    const entry = parseDesktopFile(record.slice(nl + 1), path);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  return out;
}

/** Parse one desktop file's text; path names the file (its id is its basename). */
export function parseDesktopFile(text: string, path: string): DesktopEntry | null {
  const id = path
    .split('/')
    .pop()!
    .replace(/\.desktop$/i, '');
  const values = parseGroup(text, 'Desktop Entry');
  if (!values) return null;
  const get = (key: string): string | undefined => values.get(key);
  if ((get('Type') ?? 'Application') !== 'Application') return null;
  if (isTrue(get('NoDisplay')) || isTrue(get('Hidden'))) return null;
  const name = get('Name')?.trim();
  if (!name) return null;
  const rawExec = get('Exec')?.trim() ?? '';
  const exec = expandExec(rawExec, name, path);
  return {
    id,
    path,
    name,
    comment: get('Comment')?.trim() || undefined,
    exec,
    argv: splitExec(exec),
    icon: get('Icon')?.trim() || undefined,
    terminal: isTrue(get('Terminal')),
    startupWMClass: get('StartupWMClass')?.trim() || undefined,
    categories: (get('Categories') ?? '').split(';').filter(Boolean),
  };
}

/** The keys of one group, unescaped; null when the group is absent. */
function parseGroup(text: string, group: string): Map<string, string> | null {
  const values = new Map<string, string>();
  let inside = false,
    found = false;
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    if (s.startsWith('[') && s.endsWith(']')) {
      inside = s === `[${group}]`;
      found ||= inside;
      continue;
    }
    if (!inside) continue;
    const eq = s.indexOf('=');
    if (eq < 0) continue;
    const key = s.slice(0, eq).trim();
    if (!key || values.has(key)) continue; // the first one wins
    values.set(key, unescapeValue(s.slice(eq + 1).trim()));
  }
  return found ? values : null;
}

/** true for the strings the specification gives as true ("true", case-insensitive). */
function isTrue(v: string | undefined): boolean {
  return v?.toLowerCase() === 'true';
}

/** The specification's string escapes. */
function unescapeValue(v: string): string {
  return v.replace(/\\(.)/g, (_, c: string) =>
    c === 's' ? ' ' : c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c,
  );
}

/** Exec with its field codes: %f %F %u %U %i dropped, %c and %k expanded, %% a percent sign. */
function expandExec(exec: string, name: string, path: string): string {
  return exec
    .replace(/%.?/g, (m) => {
      switch (m[1]) {
        case '%':
          return '%';
        case 'c':
          return name;
        case 'k':
          return path;
        case 'f':
        case 'F':
        case 'u':
        case 'U':
        case 'i':
          return '';
        default:
          return m;
      }
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split a command line on spaces, keeping single- and double-quoted runs and backslash escapes. */
export function splitExec(exec: string): string[] {
  const argv: string[] = [];
  let cur = '',
    quote: string | null = null,
    has = false;
  for (let i = 0; i < exec.length; i++) {
    const c = exec[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < exec.length) cur += exec[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      has = true;
    } else if (c === '\\' && i + 1 < exec.length) {
      cur += exec[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (has) argv.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has) argv.push(cur);
  return argv;
}
