// SPDX-License-Identifier: AGPL-3.0-only
// Flaxia Computers Task Manager: the sampling model
// (src/lib/computers/shell/task-manager-samples.ts).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PS_ARGS } from '../src/lib/computers/shell/task-manager.ts';
import {
  cpuPercents,
  graphMax,
  HISTORY_CAPACITY,
  memoryFacts,
  netRates,
  niceMax,
  parseCpuTimes,
  parseLinkInfo,
  parseLoadavg,
  parseMeminfo,
  parseNetDev,
  parseSample,
  parseUptime,
  percent,
  pushHistory,
  SAMPLE_MARKERS,
  sampleScript,
  taskManagerTabs,
} from '../src/lib/computers/shell/task-manager-samples.ts';

const STAT = [
  'cpu  100 0 50 850 0 0 0 0 0 0',
  'cpu0  60 0 30 510 0 0 0 0 0 0',
  'cpu1  40 0 20 340 0 0 0 0 0 0',
  'intr 12345 0 0',
  'ctxt 999',
].join('\n');

const STAT_NEXT = [
  'cpu  120 0 130 950 0 0 0 0 0 0',
  'cpu0  80 0 60 560 0 0 0 0 0 0',
  'cpu1  40 0 70 390 0 0 0 0 0 0',
].join('\n');

describe('Task Manager sample script', () => {
  it('carries every section marker and the ps columns in one command', () => {
    const script = sampleScript();
    for (const marker of Object.values(SAMPLE_MARKERS)) {
      assert.equal(script.split(marker).length - 1, 1, `${marker} printed once`);
    }
    assert.ok(script.includes(`ps ${PS_ARGS.join(' ')}`));
    assert.ok(script.includes('/proc/stat'));
    assert.ok(script.includes('/proc/meminfo'));
    assert.ok(script.includes('/proc/net/dev'));
    assert.ok(script.includes('/sys/class/net'));
  });

  it('splits the output into its marked sections', () => {
    const output = [
      SAMPLE_MARKERS.stat,
      'cpu  1 2 3 4',
      SAMPLE_MARKERS.meminfo,
      'MemTotal: 100 kB',
      SAMPLE_MARKERS.ps,
      '  1 root 0.0 0.1 100 1 00:00 systemd',
    ].join('\n');
    const sections = parseSample(output);
    assert.equal(sections.stat, 'cpu  1 2 3 4');
    assert.equal(sections.meminfo, 'MemTotal: 100 kB');
    assert.equal(sections.ps, '  1 root 0.0 0.1 100 1 00:00 systemd');
    assert.equal(sections.netdev, '');
    assert.equal(sections.uptime, '');
  });
});

describe('Task Manager CPU sampling', () => {
  it('parses the aggregate and per-CPU jiffies', () => {
    const times = parseCpuTimes(STAT);
    assert.deepEqual(
      times.map((t) => t.id),
      [null, 0, 1],
    );
    assert.deepEqual(times[0], { id: null, total: 1000, idle: 850 });
    assert.deepEqual(times[1], { id: 0, total: 600, idle: 510 });
    assert.deepEqual(times[2], { id: 1, total: 400, idle: 340 });
  });

  it('skips short, non-numeric and empty lines', () => {
    assert.deepEqual(parseCpuTimes('cpu 1 2\ncpu0 a b c d\n\n'), []);
  });

  it('computes usage from two snapshots', () => {
    const usage = cpuPercents(parseCpuTimes(STAT), parseCpuTimes(STAT_NEXT));
    assert.ok(usage);
    // Aggregate: 200 total, 100 busy. cpu0: 100 total, 50 busy. cpu1: 100 total, 50 busy.
    assert.equal(usage.total, 50);
    assert.deepEqual(usage.cores, [50, 50]);
  });

  it('reads a fully busy CPU as 100 and an idle one as 0', () => {
    const before = parseCpuTimes('cpu0 0 0 0 100\ncpu1 1 0 0 1');
    const after = parseCpuTimes('cpu0 100 0 0 100\ncpu1 1 0 0 101');
    const usage = cpuPercents(before, after);
    assert.ok(usage);
    assert.deepEqual(usage.cores, [100, 0]);
  });

  it('has no usage before a second snapshot or when nothing advanced', () => {
    assert.equal(cpuPercents([], parseCpuTimes(STAT)), null);
    const times = parseCpuTimes(STAT);
    assert.equal(cpuPercents(times, times), null);
  });
});

describe('Task Manager memory sampling', () => {
  const MEMINFO = [
    'MemTotal:        2048000 kB',
    'MemFree:          200000 kB',
    'MemAvailable:     512000 kB',
    'Buffers:           10000 kB',
    'Cached:           300000 kB',
    'SwapTotal:        524288 kB',
    'SwapFree:         262144 kB',
    'Committed_AS:    1048576 kB',
    'CommitLimit:     2097152 kB',
    'HugePages_Total:       0',
  ].join('\n');

  it('parses kB values by key', () => {
    const info = parseMeminfo(MEMINFO);
    assert.equal(info.get('MemTotal'), 2048000);
    assert.equal(info.get('SwapFree'), 262144);
    assert.equal(info.get('HugePages_Total'), 0);
  });

  it('reads used, available, cache, swap and commit facts', () => {
    const facts = memoryFacts(parseMeminfo(MEMINFO));
    assert.ok(facts);
    assert.equal(facts.totalKb, 2048000);
    assert.equal(facts.availableKb, 512000);
    assert.equal(facts.usedKb, 1536000);
    assert.equal(facts.cachedKb, 310000);
    assert.equal(facts.swapUsedKb, 262144);
    assert.equal(facts.committedKb, 1048576);
    assert.equal(facts.commitLimitKb, 2097152);
    assert.equal(percent(facts.usedKb, facts.totalKb), 75);
    assert.equal(percent(facts.committedKb ?? 0, facts.commitLimitKb ?? 0), 50);
  });

  it('falls back to free + cache without MemAvailable', () => {
    const facts = memoryFacts(parseMeminfo('MemTotal: 1000 kB\nMemFree: 200 kB\nBuffers: 100 kB\nCached: 300 kB'));
    assert.ok(facts);
    assert.equal(facts.availableKb, 600);
    assert.equal(facts.usedKb, 400);
  });

  it('reports nothing without MemTotal', () => {
    assert.equal(memoryFacts(parseMeminfo('MemFree: 1 kB')), null);
    assert.equal(percent(5, 0), 0);
  });
});

describe('Task Manager network sampling', () => {
  const NETDEV = [
    'Inter-|   Receive                                                |  Transmit',
    ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
    '    lo: 1000 10 0 0 0 0 0 0 1000 10 0 0 0 0 0 0',
    '  eth0: 2000 20 0 0 0 0 0 0 3000 30 0 0 0 0 0 0',
  ].join('\n');

  it('parses receive and transmit counters per interface', () => {
    assert.deepEqual(parseNetDev(NETDEV), [
      { iface: 'lo', rxBytes: 1000, txBytes: 1000 },
      { iface: 'eth0', rxBytes: 2000, txBytes: 3000 },
    ]);
  });

  it('turns counters into per-second rates', () => {
    const before = parseNetDev(NETDEV);
    const after = [
      { iface: 'lo', rxBytes: 1000, txBytes: 1000 },
      { iface: 'eth0', rxBytes: 5000, txBytes: 3000 },
      { iface: 'wlan0', rxBytes: 50, txBytes: 60 },
    ];
    const rates = netRates(before, after, 2);
    assert.deepEqual(
      rates.map((r) => [r.iface, r.rxPerSec, r.txPerSec]),
      [
        ['lo', 0, 0],
        ['eth0', 1500, 0],
        ['wlan0', 0, 0],
      ],
    );
  });

  it('reads 0 for a reset counter, a new interface or no elapsed time', () => {
    const rates = netRates(
      [{ iface: 'eth0', rxBytes: 500, txBytes: 500 }],
      [{ iface: 'eth0', rxBytes: 10, txBytes: 10 }],
      1,
    );
    assert.equal(rates[0]!.rxPerSec, 0);
    const noTime = netRates(
      [{ iface: 'eth0', rxBytes: 0, txBytes: 0 }],
      [{ iface: 'eth0', rxBytes: 10, txBytes: 10 }],
      0,
    );
    assert.equal(noTime[0]!.txPerSec, 0);
  });

  it('parses the adapters state and link speed', () => {
    assert.deepEqual(parseLinkInfo('eth0 up 1000\nlo unknown -1\ndown0 down \n'), [
      { iface: 'eth0', state: 'up', speedMbps: 1000 },
      { iface: 'lo', state: 'unknown', speedMbps: null },
      { iface: 'down0', state: 'down', speedMbps: null },
    ]);
  });
});

describe('Task Manager load and uptime', () => {
  it('parses the task counts', () => {
    assert.deepEqual(parseLoadavg('0.50 0.40 0.30 2/345 6789'), { running: 2, total: 345, lastPid: 6789 });
    assert.equal(parseLoadavg('nonsense'), null);
  });

  it('parses the guest uptime', () => {
    assert.equal(parseUptime('1234.56 9876.54'), 1234.56);
    assert.equal(parseUptime(''), null);
  });
});

describe('Task Manager histories', () => {
  it('appends and drops the oldest at capacity', () => {
    assert.deepEqual(pushHistory([], 1, 3), [1]);
    assert.deepEqual(pushHistory([1], 2, 3), [1, 2]);
    assert.deepEqual(pushHistory([1, 2], 3, 3), [1, 2, 3]);
    assert.deepEqual(pushHistory([1, 2, 3], 4, 3), [2, 3, 4]);
    assert.deepEqual(pushHistory([1, 2, 3], 4, 1), [4]);
    assert.equal(HISTORY_CAPACITY, 60);
  });

  it('keeps a non-finite sample as 0 rather than a hole', () => {
    assert.deepEqual(pushHistory([1], Number.NaN, 3), [1, 0]);
  });

  it('rounds a graph axis to 1/2/5 steps', () => {
    assert.equal(niceMax(0), 1);
    assert.equal(niceMax(0.5), 0.5);
    assert.equal(niceMax(1), 1);
    assert.equal(niceMax(1.5), 2);
    assert.equal(niceMax(3), 5);
    assert.equal(niceMax(7), 10);
    assert.equal(niceMax(12), 20);
    assert.equal(niceMax(101), 200);
  });

  it('scales a graph to its peak, never under the floor', () => {
    assert.equal(graphMax([0, 0]), 1);
    assert.equal(graphMax([0, 2500]), 5000);
    assert.equal(graphMax([0, 0], 1024), 2000);
  });
});

describe('Task Manager tabs', () => {
  it('shows the three base tabs, and Networking only with a real adapter', () => {
    assert.deepEqual(
      taskManagerTabs(false).map((tab) => tab.id),
      ['applications', 'processes', 'performance'],
    );
    assert.deepEqual(
      taskManagerTabs(true).map((tab) => tab.id),
      ['applications', 'processes', 'performance', 'networking'],
    );
  });
});
