<script lang="ts">
// The XP Task Manager's Performance tab: CPU and memory meters with their
// scrolling histories (one extra CPU graph per core on SMP), then the Totals
// pane. Every number is a sample taken from the guest's /proc or from
// unkernel's kernel counters; unknown figures are left out, never guessed.
import Icon from '../../computers/shell/Icon.svelte';
import { fmtBytes, fmtUptime } from '../../computers/shell/format.ts';
import { formatKb } from '../../computers/shell/task-manager.ts';
import { type JitFacts, type MemoryFacts, percent } from '../../computers/shell/task-manager-samples.ts';
import TaskManagerGraph from './TaskManagerGraph.svelte';

interface Props {
  cpuPct: number;
  cpuCores: number[];
  cpuHistory: number[];
  coreHistory: number[][];
  memory: MemoryFacts | null;
  memHistory: number[];
  processCount: number;
  threadCount: number;
  jit: JitFacts | null;
  guestUptimeSec: number | null;
  machineCpus: number;
  guestRunning: boolean;
}

let {
  cpuPct,
  cpuCores,
  cpuHistory,
  coreHistory,
  memory,
  memHistory,
  processCount,
  threadCount,
  jit,
  guestUptimeSec,
  machineCpus,
  guestRunning,
}: Props = $props();

const memPct = $derived(memory ? percent(memory.usedKb, memory.totalKb) : 0);
const commitPct = $derived(
  memory?.commitLimitKb ? percent(memory.committedKb ?? 0, memory.commitLimitKb) : null,
);
const cpuCount = $derived(cpuCores.length || machineCpus);
const sampled = $derived(cpuHistory.length > 0 || memory !== null);
const uptimeText = $derived(guestUptimeSec === null ? '—' : fmtUptime(guestUptimeSec));
const jitVisible = $derived(!!jit && jit.requested && jit.enabled);
</script>

{#if guestRunning}
  <div class="tm-perf">
    <div class="tm-perf-graphs">
      <section class="tm-perf-block">
        <h3 class="tm-perf-heading"><Icon name="cpu" size={14} /> CPU Usage</h3>
        <div
          class="tm-meter"
          role="meter"
          aria-label="CPU usage"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(cpuPct)}
        >
          <span class="tm-meter-fill cpu" style={`width: ${cpuPct.toFixed(1)}%`}></span>
        </div>
        <p class="tm-perf-value">
          {cpuHistory.length ? `${Math.round(cpuPct)}%` : '…'} · {cpuCount} {cpuCount === 1 ? 'CPU' : 'CPUs'}
        </p>
        <h4 class="tm-graph-heading">CPU Usage History</h4>
        <TaskManagerGraph values={cpuHistory} max={100} color="cpu" label="CPU usage history" height={70} />
        {#if cpuCores.length > 1}
          <div class="tm-core-grid">
            {#each cpuCores as value, index (index)}
              <figure class="tm-core">
                <figcaption>CPU {index}</figcaption>
                <TaskManagerGraph
                  values={coreHistory[index] ?? []}
                  max={100}
                  color="cpu"
                  label={`CPU ${index} usage history`}
                  height={26}
                  compact
                />
                <span class="tm-core-value">{Math.round(value)}%</span>
              </figure>
            {/each}
          </div>
        {/if}
      </section>

      <section class="tm-perf-block">
        <h3 class="tm-perf-heading"><Icon name="mem" size={14} /> MEM Usage</h3>
        <div
          class="tm-meter"
          role="meter"
          aria-label="Memory usage"
          aria-valuemin={0}
          aria-valuemax={memory?.totalKb ?? 0}
          aria-valuenow={memory?.usedKb ?? 0}
        >
          <span class="tm-meter-fill mem" style={`width: ${memPct.toFixed(1)}%`}></span>
        </div>
        <p class="tm-perf-value">
          {#if memory}
            {formatKb(memory.usedKb)} of {formatKb(memory.totalKb)} ({Math.round(memPct)}%)
          {:else}
            …
          {/if}
        </p>
        <h4 class="tm-graph-heading">Memory Usage History</h4>
        <TaskManagerGraph values={memHistory} max={100} color="mem" label="Memory usage history" height={70} />
      </section>
    </div>

    <div class="tm-totals" aria-label="Totals">
      <div class="tm-fact-group">
        <h3>Processes</h3>
        <dl class="tm-facts">
          <dt>Processes</dt>
          <dd>{processCount}</dd>
          <dt>Threads</dt>
          <dd>{threadCount}</dd>
          <dt>Uptime</dt>
          <dd>{uptimeText}</dd>
        </dl>
      </div>

      <div class="tm-fact-group">
        <h3>Physical Memory</h3>
        <dl class="tm-facts">
          {#if memory}
            <dt>Total</dt>
            <dd>{formatKb(memory.totalKb)}</dd>
            <dt>Available</dt>
            <dd>{formatKb(memory.availableKb)}</dd>
            <dt>System Cache</dt>
            <dd>{formatKb(memory.cachedKb)}</dd>
          {:else}
            <dt>Total</dt>
            <dd>…</dd>
          {/if}
        </dl>
      </div>

      <div class="tm-fact-group">
        <h3>Commit Charge</h3>
        <dl class="tm-facts">
          {#if memory?.commitLimitKb}
            <dt>Total</dt>
            <dd>{formatKb(memory.committedKb ?? 0)}</dd>
            <dt>Limit</dt>
            <dd>{formatKb(memory.commitLimitKb)}</dd>
            <dt>Charge</dt>
            <dd>{Math.round(commitPct ?? 0)}%</dd>
          {:else}
            <dt>Total</dt>
            <dd>not reported</dd>
          {/if}
        </dl>
      </div>

      <div class="tm-fact-group">
        <h3>Page File</h3>
        <dl class="tm-facts">
          {#if memory && memory.swapTotalKb > 0}
            <dt>Used</dt>
            <dd>{formatKb(memory.swapUsedKb)}</dd>
            <dt>Total</dt>
            <dd>{formatKb(memory.swapTotalKb)}</dd>
          {:else}
            <dt>Used</dt>
            <dd>None</dd>
          {/if}
        </dl>
      </div>

      {#if jitVisible && jit}
        <div class="tm-fact-group">
          <h3>Kernel (JIT)</h3>
          <dl class="tm-facts">
            <dt>Blocks</dt>
            <dd>{jit.live} / {jit.compiled}</dd>
            <dt>Module Memory</dt>
            <dd>{fmtBytes(jit.bytes)}</dd>
            <dt>Compile Time</dt>
            <dd>{(jit.compileMs / 1000).toFixed(1)} s</dd>
          </dl>
        </div>
      {/if}
    </div>

    {#if !sampled}
      <p class="tm-perf-note muted">Waiting for the first sample…</p>
    {/if}
  </div>
{:else}
  <div class="tm-notice">
    <span class="tm-notice-icon"><Icon name="activity" size={22} /></span>
    <div>
      <p class="tm-notice-title">Flaxia Computers is not running</p>
      <p class="muted">Start the PC to see its CPU, memory and process totals here.</p>
    </div>
  </div>
{/if}
