// SPDX-License-Identifier: AGPL-3.0-only
// Flaxia Computers Task Manager: the pure process model
// (src/lib/computers/shell/task-manager.ts).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type AppRow,
  appStatus,
  filterProcesses,
  formatCpuTime,
  formatKb,
  type GuestProcess,
  PS_ARGS,
  parseCpuTime,
  parsePs,
  sortProcesses,
  summarize,
} from '../src/lib/computers/shell/task-manager.ts';

// A realistic `ps -eo pid=,user=,pcpu=,pmem=,rss=,nlwp=,time=,comm=` snapshot:
// a header ps would not print with `=`, blank lines, CRLF, and malformed lines.
const PS_OUTPUT = [
  '  PID USER     %CPU %MEM    RSS NLWP     TIME COMMAND',
  '    1 root      0.0  0.4  16800    1 00:00:01 systemd',
  '',
  '  142 root      0.0  0.3  11200    2 00:00:00 systemd-journald',
  '  421 user      2.5  0.6  32200    1    00:03 bash',
  '  900 user      0.1  0.2   4096    4 00:00:00 htop',
  ' 1234 user     12.5  1.2 204800   32 1-02:03:04 firefox',
  ' 1235 user      3.0  0.8  98304    8    01:02 Web Content',
  '  bad line without numbers',
  '  700 nobody    0.0  0.0',
  '  abc root      0.0  0.0  1000    1 00:00:00 broken',
].join('\r\n');

const ROWS: GuestProcess[] = [
  { pid: 30, user: 'root', cpu: 1, mem: 1, rssKb: 300, threads: 3, cpuTimeSec: 30, command: 'bash' },
  { pid: 10, user: 'user', cpu: 5, mem: 2, rssKb: 100, threads: 1, cpuTimeSec: 10, command: 'zsh' },
  { pid: 20, user: 'daemon', cpu: 1, mem: 3, rssKb: 200, threads: 2, cpuTimeSec: 20, command: 'Alpha' },
];

const pids = (rows: GuestProcess[]): number[] => rows.map((row) => row.pid);

describe('Task Manager ps parsing', () => {
  it('asks ps for the eight columns without a header', () => {
    assert.deepEqual(PS_ARGS, ['-eo', 'pid=,user=,pcpu=,pmem=,rss=,nlwp=,time=,comm=']);
  });

  it('parses a realistic snapshot and skips headers, blanks and malformed lines', () => {
    const rows = parsePs(PS_OUTPUT);
    assert.equal(rows.length, 6);
    assert.deepEqual(rows[0], {
      pid: 1,
      user: 'root',
      cpu: 0,
      mem: 0.4,
      rssKb: 16800,
      threads: 1,
      cpuTimeSec: 1,
      command: 'systemd',
    });
    assert.deepEqual(rows[1], {
      pid: 142,
      user: 'root',
      cpu: 0,
      mem: 0.3,
      rssKb: 11200,
      threads: 2,
      cpuTimeSec: 0,
      command: 'systemd-journald',
    });
    assert.deepEqual(rows[4], {
      pid: 1234,
      user: 'user',
      cpu: 12.5,
      mem: 1.2,
      rssKb: 204800,
      threads: 32,
      cpuTimeSec: 93_784,
      command: 'firefox',
    });
    assert.deepEqual(rows[5], {
      pid: 1235,
      user: 'user',
      cpu: 3,
      mem: 0.8,
      rssKb: 98304,
      threads: 8,
      cpuTimeSec: 62,
      command: 'Web Content',
    });
  });

  it('keeps a command with spaces and tolerates extra spaces and comma decimals', () => {
    const rows = parsePs('  42   user   1,5   0,5   1024   2   00:01   Web   Content  \n');
    assert.deepEqual(rows, [
      {
        pid: 42,
        user: 'user',
        cpu: 1.5,
        mem: 0.5,
        rssKb: 1024,
        threads: 2,
        cpuTimeSec: 1,
        command: 'Web   Content',
      },
    ]);
  });

  it('returns nothing for empty output', () => {
    assert.deepEqual(parsePs(''), []);
    assert.deepEqual(parsePs('\n \r\n'), []);
  });
});

describe('Task Manager CPU time', () => {
  it('parses MM:SS, HH:MM:SS and D-HH:MM:SS', () => {
    assert.equal(parseCpuTime('00:03'), 3);
    assert.equal(parseCpuTime('01:02'), 62);
    assert.equal(parseCpuTime('1:02:03'), 3723);
    assert.equal(parseCpuTime('1-02:03:04'), 93_784);
    assert.equal(parseCpuTime(' not-a-time '), 0);
  });

  it('formats seconds the way the column shows them', () => {
    assert.equal(formatCpuTime(0), '0:00');
    assert.equal(formatCpuTime(3), '0:03');
    assert.equal(formatCpuTime(62), '1:02');
    assert.equal(formatCpuTime(3723), '1:02:03');
    assert.equal(formatCpuTime(-5), '0:00');
  });
});

describe('Task Manager sorting', () => {
  it('sorts by pid both ways without mutating the input', () => {
    assert.deepEqual(pids(sortProcesses(ROWS, 'pid', 1)), [10, 20, 30]);
    assert.deepEqual(pids(sortProcesses(ROWS, 'pid', -1)), [30, 20, 10]);
    assert.deepEqual(pids(ROWS), [30, 10, 20]);
  });

  it('sorts by cpu both ways and keeps equal rows in input order', () => {
    // 30 and 20 tie at cpu 1: stable, in both directions.
    assert.deepEqual(pids(sortProcesses(ROWS, 'cpu', -1)), [10, 30, 20]);
    assert.deepEqual(pids(sortProcesses(ROWS, 'cpu', 1)), [30, 20, 10]);
  });

  it('sorts text by code units, not the locale', () => {
    // 'Alpha' < 'bash' < 'zsh' in code-unit order (upper case first).
    assert.deepEqual(pids(sortProcesses(ROWS, 'command', 1)), [20, 30, 10]);
    assert.deepEqual(pids(sortProcesses(ROWS, 'command', -1)), [10, 30, 20]);
    assert.deepEqual(pids(sortProcesses(ROWS, 'user', 1)), [20, 30, 10]);
  });

  it('sorts by mem, rss, cpu time and threads numerically', () => {
    assert.deepEqual(pids(sortProcesses(ROWS, 'mem', 1)), [30, 10, 20]);
    assert.deepEqual(pids(sortProcesses(ROWS, 'rss', -1)), [30, 20, 10]);
    assert.deepEqual(pids(sortProcesses(ROWS, 'time', -1)), [30, 20, 10]);
    assert.deepEqual(pids(sortProcesses(ROWS, 'threads', -1)), [30, 20, 10]);
  });
});

describe('Task Manager filtering', () => {
  const rows: GuestProcess[] = [
    { pid: 42, user: 'alice', cpu: 0, mem: 0, rssKb: 10, threads: 1, cpuTimeSec: 0, command: 'nginx: worker' },
    { pid: 142, user: 'bob', cpu: 0, mem: 0, rssKb: 20, threads: 1, cpuTimeSec: 0, command: 'bash' },
    { pid: 7, user: 'www-data', cpu: 0, mem: 0, rssKb: 30, threads: 1, cpuTimeSec: 0, command: 'nginx: master' },
  ];

  it('matches pid, user or command, ignoring case and spaces', () => {
    assert.deepEqual(pids(filterProcesses(rows, '7')), [7]);
    assert.deepEqual(pids(filterProcesses(rows, 'BOB')), [142]);
    assert.deepEqual(pids(filterProcesses(rows, '  NGINX  ')), [42, 7]);
    assert.deepEqual(pids(filterProcesses(rows, 'www')), [7]);
  });

  it('keeps every row for an empty query, as a copy', () => {
    const all = filterProcesses(rows, '   ');
    assert.deepEqual(all, rows);
    assert.notEqual(all, rows);
  });
});

describe('Task Manager totals and sizes', () => {
  it('sums count, cpu, mem, rss and threads', () => {
    const totals = summarize([
      { pid: 1, user: 'root', cpu: 1.5, mem: 0.4, rssKb: 1000, threads: 1, cpuTimeSec: 0, command: 'a' },
      { pid: 2, user: 'user', cpu: 2.5, mem: 0.6, rssKb: 2048, threads: 3, cpuTimeSec: 0, command: 'b' },
    ]);
    assert.equal(totals.count, 2);
    assert.equal(totals.threads, 4);
    assert.ok(Math.abs(totals.cpu - 4) < 1e-9);
    assert.ok(Math.abs(totals.mem - 1) < 1e-9);
    assert.equal(totals.rssKb, 3048);
  });

  it('totals an empty table to zero', () => {
    assert.deepEqual(summarize([]), { count: 0, cpu: 0, mem: 0, rssKb: 0, threads: 0 });
  });

  it('formats KiB as the shell formats bytes', () => {
    assert.equal(formatKb(0), '0 B');
    assert.equal(formatKb(512), '512 KiB');
    assert.equal(formatKb(1536), '1.5 MiB');
    assert.equal(formatKb(2048), '2.0 MiB');
    assert.equal(formatKb(1024 * 1024), '1.0 GiB');
  });
});

describe('Task Manager application status', () => {
  const row = (active: boolean, minimized: boolean): AppRow => ({
    id: 'page:terminal',
    title: 'Terminal',
    icon: 'terminal',
    active,
    minimized,
    kind: 'page',
  });

  it('reads every live window as Running (there is no hang detection)', () => {
    assert.equal(appStatus(row(true, false)), 'Running');
    assert.equal(appStatus(row(false, true)), 'Running');
    assert.equal(appStatus(row(false, false)), 'Running');
  });
});
