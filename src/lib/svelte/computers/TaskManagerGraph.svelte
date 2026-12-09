<script lang="ts">
// The XP Task Manager's history graph: a grid with the last `capacity`
// samples as a scrolling line. Values are real samples (percentages, or
// bytes per second with an auto max); nothing is smoothed or made up.

interface Props {
  values: readonly number[];
  capacity?: number;
  /** The value at the graph's top; 100 for percentages. */
  max?: number;
  color?: 'cpu' | 'mem' | 'net';
  /** Read out by screen readers and shown as the graph's title. */
  label: string;
  height?: number;
  compact?: boolean;
}

let { values, capacity = 60, max = 100, color = 'cpu', label, height = 64, compact = false }: Props = $props();

const safeMax = $derived(max > 0 ? max : 1);
const latest = $derived(values.at(-1) ?? 0);

// Pad on the left so a young history grows from the left edge and scrolls
// right, like XP's.
const points = $derived.by(() => {
  const cap = Math.max(2, Math.trunc(capacity));
  const kept = values.slice(-cap);
  const padded = [...Array.from({ length: cap - kept.length }, () => 0), ...kept];
  return padded.map((value, index) => {
    const x = (index / (padded.length - 1)) * 100;
    const pct = Math.min(100, Math.max(0, (value / safeMax) * 100));
    return `${x.toFixed(2)},${(100 - pct).toFixed(2)}`;
  });
});

const line = $derived(points.join(' '));
const area = $derived(`0,100 ${line} 100,100`);
const readout = $derived(`${label}: ${latest.toFixed(1)}`);
</script>

<svg
  class="tm-graph"
  class:compact
  class:cpu={color === 'cpu'}
  class:mem={color === 'mem'}
  class:net={color === 'net'}
  style={`height: ${height}px`}
  viewBox="0 0 100 100"
  preserveAspectRatio="none"
  role="img"
  aria-label={readout}
>
  <title>{readout}</title>
  <g class="tm-graph-grid" aria-hidden="true">
    {#each [25, 50, 75] as y (y)}
      <line x1="0" y1={y} x2="100" y2={y} />
    {/each}
    {#each [10, 20, 30, 40, 50, 60, 70, 80, 90] as x (x)}
      <line x1={x} y1="0" x2={x} y2="100" />
    {/each}
  </g>
  {#if values.length}
    <polygon class="tm-graph-area" points={area} />
    <polyline class="tm-graph-line" points={line} />
  {/if}
</svg>
