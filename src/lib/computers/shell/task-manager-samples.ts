// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Flaxia
//
// Flaxia Computers Task Manager: the sampling model behind TaskManager.svelte.
// One small shell command reads the guest's /proc (stat, meminfo, net/dev,
// loadavg, uptime), the net devices' state and ps; this module turns that text
// into CPU, memory, network and uptime facts and keeps the scrolling
// histories. Kept out of the component so it can be unit-tested
// (tests/computers-task-manager-samples.test.ts).
//
// Nothing here invents a number: a section that failed to read stays empty and
// the UI says it has no data.

import { PS_ARGS } from './task-manager.ts';

/** The section markers the sample script prints before each table. */
export const SAMPLE_MARKERS = {
  stat: '@@tm:stat',
  meminfo: '@@tm:meminfo',
  netdev: '@@tm:netdev',
  link: '@@tm:link',
  loadavg: '@@tm:loadavg',
  uptime: '@@tm:uptime',
  ps: '@@tm:ps',
} as const;

export type SampleSection = keyof typeof SAMPLE_MARKERS;

/** One sample's raw sections, by marker. A failed read leaves its section empty. */
export type SampleSections = Record<SampleSection, string>;

/**
 * The single guest command one Task Manager sample runs. The markers let one
 * exec carry every table, so the guest sees at most one short command per
 * second. `ps` is last: its exit status is the command's.
 */
export function sampleScript(): string {
  return [
    `echo ${SAMPLE_MARKERS.stat}`,
    'cat /proc/stat',
    `echo ${SAMPLE_MARKERS.meminfo}`,
    'cat /proc/meminfo',
    `echo ${SAMPLE_MARKERS.netdev}`,
    'cat /proc/net/dev',
    `echo ${SAMPLE_MARKERS.link}`,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: ${i##*/} is shell parameter expansion, not a JS template
    'for i in /sys/class/net/*; do [ -e "$i" ] || continue; n=${i##*/}; printf "%s %s %s\\n" "$n" "$(cat "$i/operstate" 2>/dev/null)" "$(cat "$i/speed" 2>/dev/null)"; done',
    `echo ${SAMPLE_MARKERS.loadavg}`,
    'cat /proc/loadavg',
    `echo ${SAMPLE_MARKERS.uptime}`,
    'cat /proc/uptime',
    `echo ${SAMPLE_MARKERS.ps}`,
    `ps ${PS_ARGS.join(' ')}`,
  ].join('\n');
}

/** Split a sample's output on the marker lines. */
export function parseSample(output: string): SampleSections {
  const sections: SampleSections = { stat: '', meminfo: '', netdev: '', link: '', loadavg: '', uptime: '', ps: '' };
  const byMarker = new Map<string, SampleSection>(
    (Object.entries(SAMPLE_MARKERS) as [SampleSection, string][]).map(([section, marker]) => [marker, section]),
  );
  const collected = new Map<SampleSection, string[]>();
  let current: SampleSection | null = null;
  for (const line of output.split(/\r?\n/)) {
    const section = byMarker.get(line.trim());
    if (section) {
      current = section;
      if (!collected.has(section)) collected.set(section, []);
      continue;
    }
    if (current) collected.get(current)!.push(line);
  }
  for (const [section, lines] of collected) sections[section] = lines.join('\n');
  return sections;
}

// ---- CPU -----------------------------------------------------------------

/** One /proc/stat CPU line: total jiffies and idle ones (idle + iowait). */
export interface CpuTimes {
  /** null for the aggregate `cpu` line, else the CPU number. */
  id: number | null;
  total: number;
  idle: number;
}

/** Parse the `cpu`/`cpuN` lines of /proc/stat. Other lines are ignored. */
export function parseCpuTimes(text: string): CpuTimes[] {
  const out: CpuTimes[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const match = /^cpu(\d*)\s+(.+)$/.exec(raw.trim());
    if (!match) continue;
    const fields = match[2]!.trim().split(/\s+/).map(Number);
    if (fields.length < 4 || fields.some((n) => !Number.isFinite(n))) continue;
    const [user, nice, system, idle, iowait = 0, irq = 0, softirq = 0, steal = 0] = fields;
    const total = user + nice + system + idle + iowait + irq + softirq + steal;
    if (!(total > 0)) continue;
    out.push({ id: match[1] ? Number(match[1]) : null, total, idle: idle + iowait });
  }
  return out;
}

/** The CPUs' usage between two snapshots, 0 to 100. */
export interface CpuUsage {
  /** The aggregate `cpu` line, or the cores' average without one. */
  total: number;
  /** One entry per CPU, in CPU order. */
  cores: number[];
}

const clampPercent = (n: number): number => Math.min(100, Math.max(0, n));

const average = (values: readonly number[]): number =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;

/**
 * Usage between two /proc/stat snapshots. Null until both exist (the first
 * sample has no delta). Per-CPU values keep the CPU order and drop a CPU
 * that vanished.
 */
export function cpuPercents(previous: readonly CpuTimes[], current: readonly CpuTimes[]): CpuUsage | null {
  const before = new Map(previous.map((times) => [times.id, times]));
  let total: number | null = null;
  const cores = new Map<number, number>();
  for (const now of current) {
    const then = before.get(now.id);
    if (!then) continue;
    const deltaTotal = now.total - then.total;
    if (deltaTotal <= 0) continue;
    const pct = clampPercent(((deltaTotal - (now.idle - then.idle)) / deltaTotal) * 100);
    if (now.id === null) total = pct;
    else cores.set(now.id, pct);
  }
  const coreValues = [...cores.entries()].sort(([a], [b]) => a - b).map(([, pct]) => pct);
  if (total === null && !coreValues.length) return null;
  return { total: total ?? average(coreValues), cores: coreValues };
}

// ---- memory --------------------------------------------------------------

/** /proc/meminfo's `Key: 123 kB` lines, by key. */
export function parseMeminfo(text: string): Map<string, number> {
  const info = new Map<string, number>();
  for (const raw of text.split(/\r?\n/)) {
    const match = /^([A-Za-z_()0-9]+):\s+(\d+)(?:\s*kB)?\s*$/.exec(raw.trim());
    if (match) info.set(match[1]!, Number(match[2]));
  }
  return info;
}

/** The memory figures the Performance tab and its graph show, in KiB. */
export interface MemoryFacts {
  totalKb: number;
  freeKb: number;
  availableKb: number;
  usedKb: number;
  /** Buffers + Cached: reclaimable, XP's "System Cache". */
  cachedKb: number;
  swapTotalKb: number;
  swapFreeKb: number;
  swapUsedKb: number;
  committedKb: number | null;
  commitLimitKb: number | null;
}

/** Memory facts from meminfo; null when the guest reported no MemTotal. */
export function memoryFacts(info: ReadonlyMap<string, number>): MemoryFacts | null {
  const totalKb = info.get('MemTotal') ?? 0;
  if (!(totalKb > 0)) return null;
  const freeKb = Math.min(totalKb, info.get('MemFree') ?? 0);
  const cachedKb = (info.get('Buffers') ?? 0) + (info.get('Cached') ?? 0);
  const availableKb = Math.min(totalKb, info.get('MemAvailable') ?? freeKb + cachedKb);
  const swapTotalKb = info.get('SwapTotal') ?? 0;
  const swapFreeKb = Math.min(swapTotalKb, info.get('SwapFree') ?? 0);
  return {
    totalKb,
    freeKb,
    availableKb,
    usedKb: Math.max(0, totalKb - availableKb),
    cachedKb,
    swapTotalKb,
    swapFreeKb,
    swapUsedKb: swapTotalKb - swapFreeKb,
    committedKb: info.get('Committed_AS') ?? null,
    commitLimitKb: info.get('CommitLimit') ?? null,
  };
}

/** A share of a whole as a clamped percentage: 0 for an empty whole. */
export function percent(part: number, whole: number): number {
  return whole > 0 ? clampPercent((part / whole) * 100) : 0;
}

// ---- network -------------------------------------------------------------

/** One interface's cumulative /proc/net/dev counters, in bytes. */
export interface NetCounters {
  iface: string;
  rxBytes: number;
  txBytes: number;
}

/** Parse /proc/net/dev (the two header lines are skipped). */
export function parseNetDev(text: string): NetCounters[] {
  const out: NetCounters[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const at = raw.indexOf(':');
    if (at < 0) continue;
    const iface = raw.slice(0, at).trim();
    if (!iface) continue;
    const fields = raw
      .slice(at + 1)
      .trim()
      .split(/\s+/)
      .map(Number);
    if (fields.length < 9 || fields.some((n) => !Number.isFinite(n))) continue;
    out.push({ iface, rxBytes: fields[0]!, txBytes: fields[8]! });
  }
  return out;
}

/** /sys/class/net/<iface>/{operstate,speed}: what the adapter says about itself. */
export interface LinkInfo {
  iface: string;
  state: string;
  speedMbps: number | null;
}

/** Parse the `iface state speed` lines the sample script prints. */
export function parseLinkInfo(text: string): LinkInfo[] {
  const out: LinkInfo[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const [iface, state, speed] = raw.trim().split(/\s+/);
    if (!iface || iface === '*') continue;
    const mbps = Number(speed);
    out.push({
      iface,
      state: state || 'unknown',
      speedMbps: Number.isFinite(mbps) && mbps > 0 ? mbps : null,
    });
  }
  return out;
}

/** An interface's counters plus the rates between two samples. */
export interface NetRate extends NetCounters {
  rxPerSec: number;
  txPerSec: number;
}

/**
 * Rates between two /proc/net/dev snapshots, in bytes per second. A counter
 * that went backwards (the interface was reset) reads 0, and a new interface
 * has counters but no rate yet.
 */
export function netRates(
  previous: readonly NetCounters[],
  current: readonly NetCounters[],
  seconds: number,
): NetRate[] {
  const before = new Map(previous.map((entry) => [entry.iface, entry]));
  const dt = Math.max(seconds, 0);
  return current.map((now) => {
    const then = before.get(now.iface);
    const perSec = (value: number, old: number | undefined): number =>
      then && old !== undefined && dt > 0 ? Math.max(0, value - old) / dt : 0;
    return {
      ...now,
      rxPerSec: perSec(now.rxBytes, then?.rxBytes),
      txPerSec: perSec(now.txBytes, then?.txBytes),
    };
  });
}

// ---- load and uptime -----------------------------------------------------

/** /proc/loadavg's task counts. */
export interface LoadFacts {
  running: number;
  total: number;
  lastPid: number;
}

/** Parse the `0.00 0.01 0.05 running/total lastpid` line. */
export function parseLoadavg(text: string): LoadFacts | null {
  const match = /^([\d.]+)\s+[\d.]+\s+[\d.]+\s+(\d+)\/(\d+)\s+(\d+)/.exec(text.trim());
  if (!match) return null;
  return { running: Number(match[2]), total: Number(match[3]), lastPid: Number(match[4]) };
}

/** /proc/uptime's first number: seconds since boot. */
export function parseUptime(text: string): number | null {
  const field = text.trim().split(/\s+/)[0];
  if (!field) return null;
  const seconds = Number(field);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

// ---- histories -----------------------------------------------------------

/** Points kept in one history: at the normal speed, a minute of samples. */
export const HISTORY_CAPACITY = 60;

/** Append one sample, dropping the oldest past `capacity`. */
export function pushHistory(history: readonly number[], value: number, capacity = HISTORY_CAPACITY): number[] {
  const limit = Math.max(1, Math.trunc(capacity));
  const kept = history.slice(Math.max(0, history.length - (limit - 1)));
  return [...kept, Number.isFinite(value) ? value : 0];
}

/** The smallest 1/2/5 × 10^n at or above `value`: a readable graph axis. */
export function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  // The epsilon keeps 0.5 from reading as 5.000000000000001.
  const step = normalized <= 1 + 1e-9 ? 1 : normalized <= 2 + 1e-9 ? 2 : normalized <= 5 + 1e-9 ? 5 : 10;
  return step * magnitude;
}

/** The axis max for a history: its peak, never under `floor`. */
export function graphMax(values: readonly number[], floor = 1): number {
  return niceMax(Math.max(floor, ...values));
}

// ---- kernel counters -----------------------------------------------------

/**
 * The unkernel JIT counters the SDK exposes (a subset of JitStats), passed
 * through from ComputersPage. They describe the kernel's compiled blocks,
 * not the guest's memory, so the UI labels them "Kernel (JIT)".
 */
export interface JitFacts {
  enabled: boolean;
  requested: boolean;
  compiled: number;
  live: number;
  maxLive: number;
  bytes: number;
  compileMs: number;
}

// ---- tabs ----------------------------------------------------------------

export type TaskManagerTabId = 'applications' | 'processes' | 'performance' | 'networking';

export interface TaskManagerTab {
  id: TaskManagerTabId;
  title: string;
}

const BASE_TABS: readonly TaskManagerTab[] = [
  { id: 'applications', title: 'Applications' },
  { id: 'processes', title: 'Processes' },
  { id: 'performance', title: 'Performance' },
];

/**
 * The tabs to show. Networking joins once a real adapter (anything but
 * loopback) reports counters. A Users tab would need real sessions, which this
 * single-session guest does not expose, so there is none.
 */
export function taskManagerTabs(hasNetwork: boolean): readonly TaskManagerTab[] {
  return hasNetwork ? [...BASE_TABS, { id: 'networking', title: 'Networking' }] : BASE_TABS;
}
