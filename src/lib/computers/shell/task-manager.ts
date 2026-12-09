// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Flaxia
//
// Flaxia Computers Task Manager: the pure process model behind
// TaskManager.svelte, kept out of the component so it can be unit-tested
// (tests/computers-task-manager.test.ts).
//
// unkernel's web/src has no Task Manager (only htop's launcher entry), so the
// UI follows the classic Task Manager. The process table is what
// `ps -eo pid=,user=,pcpu=,pmem=,rss=,nlwp=,time=,comm=` prints in the guest
// (procps), parsed tolerantly: a header, a blank line or a line with a missing
// field is skipped rather than failing the whole snapshot.
//
// formatKb() reuses fmtBytes() from format.ts, which is ported from unkernel's
// web/src/format.ts (MIT, Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>).

import { fmtBytes } from './format.ts';

/** One process row, as the guest's `ps` prints it. RSS is in KiB. */
export interface GuestProcess {
  pid: number;
  user: string;
  /** Percent of one CPU. */
  cpu: number;
  /** Percent of the guest's memory. */
  mem: number;
  rssKb: number;
  /** Threads in the process (ps NLWP). */
  threads: number;
  /** Cumulative CPU time in seconds (ps TIME). */
  cpuTimeSec: number;
  command: string;
}

/** The `ps` arguments: no header, one space-separated line per process. */
export const PS_ARGS = ['-eo', 'pid=,user=,pcpu=,pmem=,rss=,nlwp=,time=,comm='];

// pid user %cpu %mem rss nlwp time command; the command runs to the end of the
// line, so it may contain spaces. A comma decimal separator (a non-C locale)
// is accepted too.
const PS_LINE =
  /^(\d+)\s+(\S+)\s+([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+))\s+([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+))\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/;

const toNumber = (text: string | undefined): number => (text ? Number(text.replace(',', '.')) : Number.NaN);

/**
 * ps's TIME column as seconds: MM:SS, HH:MM:SS or D-HH:MM:SS (procps).
 * Anything else is 0, so another ps never breaks the table.
 */
export function parseCpuTime(text: string): number {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!match) return 0;
  return Number(match[1] ?? 0) * 86_400 + Number(match[2] ?? 0) * 3600 + Number(match[3]) * 60 + Number(match[4]);
}

/** Seconds as the CPU Time column: 3:07, 1:02:03. */
export function formatCpuTime(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const h = Math.floor(whole / 3600);
  const m = Math.floor(whole / 60) % 60;
  const s = whole % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/**
 * Parse `ps` output into rows. Tolerates leading/trailing spaces, multiple
 * spaces between fields, a header line, blank lines and CRLF; malformed lines
 * are skipped. The command keeps its spaces.
 */
export function parsePs(output: string): GuestProcess[] {
  const rows: GuestProcess[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = PS_LINE.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const user = match[2];
    const cpu = toNumber(match[3]);
    const mem = toNumber(match[4]);
    const rssKb = Number(match[5]);
    const threads = Number(match[6]);
    const cpuTimeSec = parseCpuTime(match[7]);
    const command = match[8];
    if (!Number.isSafeInteger(pid) || pid < 0 || !user || !command) continue;
    if (!Number.isFinite(cpu) || !Number.isFinite(mem) || !Number.isSafeInteger(rssKb) || rssKb < 0) continue;
    if (!Number.isSafeInteger(threads) || threads < 0) continue;
    rows.push({ pid, user, cpu, mem, rssKb, threads, cpuTimeSec, command });
  }
  return rows;
}

/** The processes table's sortable columns. */
export type ProcessSort = 'pid' | 'cpu' | 'mem' | 'rss' | 'command' | 'user' | 'time' | 'threads';

/** Locale-insensitive text order (code units, never localeCompare). */
function compareText(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

const COMPARE: { [K in ProcessSort]: (a: GuestProcess, b: GuestProcess) => number } = {
  pid: (a, b) => a.pid - b.pid,
  cpu: (a, b) => a.cpu - b.cpu,
  mem: (a, b) => a.mem - b.mem,
  rss: (a, b) => a.rssKb - b.rssKb,
  command: (a, b) => compareText(a.command, b.command),
  user: (a, b) => compareText(a.user, b.user),
  time: (a, b) => a.cpuTimeSec - b.cpuTimeSec,
  threads: (a, b) => a.threads - b.threads,
};

/**
 * Sort by one column. Stable in both directions: equal rows keep their input
 * order (the original index breaks the tie, not `dir`). Numbers compare
 * numerically, text by code units.
 */
export function sortProcesses(rows: GuestProcess[], key: ProcessSort, dir: 1 | -1): GuestProcess[] {
  const compare = COMPARE[key];
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const by = compare(a.row, b.row);
      return by === 0 ? a.index - b.index : by * dir;
    })
    .map((entry) => entry.row);
}

/**
 * Keep the rows whose PID, user or command contains `query`, ignoring case
 * and surrounding spaces. An empty query keeps every row.
 */
export function filterProcesses(rows: GuestProcess[], query: string): GuestProcess[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows.slice();
  return rows.filter(
    (row) => String(row.pid).includes(q) || row.user.toLowerCase().includes(q) || row.command.toLowerCase().includes(q),
  );
}

/** The totals the status bar and the Performance tab show. */
export function summarize(rows: GuestProcess[]): {
  count: number;
  cpu: number;
  mem: number;
  rssKb: number;
  threads: number;
} {
  let count = 0;
  let cpu = 0;
  let mem = 0;
  let rssKb = 0;
  let threads = 0;
  for (const row of rows) {
    count += 1;
    cpu += row.cpu;
    mem += row.mem;
    rssKb += row.rssKb;
    threads += row.threads;
  }
  return { count, cpu, mem, rssKb, threads };
}

/** KiB as the shell prints sizes: 512 KiB, 1.5 MiB. */
export function formatKb(kb: number): string {
  return fmtBytes(kb * 1024);
}

/** One row of the Applications tab: a page window or a guest Wayland window. */
export interface AppRow {
  /** `page:<id>` or `guest:<key>`. */
  id: string;
  title: string;
  icon: string;
  active: boolean;
  minimized: boolean;
  kind: 'page' | 'guest';
}

/**
 * The Applications tab's Status column. Every listed window is a live task
 * (it can still be switched to or ended); nothing here detects a hung one, so
 * XP's "Not responding" would be invented and is never shown.
 */
export function appStatus(_row: AppRow): 'Running' {
  return 'Running';
}
