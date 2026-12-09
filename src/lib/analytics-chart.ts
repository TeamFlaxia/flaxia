// Pure geometry helpers for the analytics line chart.

export interface ChartPoint {
  x: number;
  y: number;
}

export interface ChartScale {
  /** Value at the top of the plot. */
  top: number;
  /** Distance between horizontal grid lines. */
  step: number;
}

/** Rounds a maximum value up to a 1/2/5×10^n grid so axis labels stay readable. */
export function niceScale(max: number, targetTicks = 5): ChartScale {
  if (!Number.isFinite(max) || max <= 0) return { top: 1, step: 1 };
  const rough = max / Math.max(1, targetTicks);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const residual = rough / magnitude;
  const factor = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10;
  const step = clean(factor * magnitude);
  return { top: clean(Math.ceil(max / step - 1e-9) * step), step };
}

/** Values from zero to the top of the scale, spaced by one step. */
export function scaleTicks({ top, step }: ChartScale): number[] {
  const count = Math.round(top / step);
  return Array.from({ length: count + 1 }, (_, index) => clean(index * step));
}

/** Indices to label on the x axis, always including the first and last. */
export function labelIndices(count: number, maxLabels: number): number[] {
  if (count <= 0) return [];
  const labels = Math.min(count, Math.max(2, Math.floor(maxLabels)));
  if (labels <= 2) return count === 1 ? [0] : [0, count - 1];
  const indices = new Set<number>();
  for (let i = 0; i < labels; i++) indices.add(Math.round((i * (count - 1)) / (labels - 1)));
  return [...indices].sort((a, b) => a - b);
}

/** Nearest series index for a pointer position expressed as a 0–1 ratio. */
export function nearestIndex(ratio: number, count: number): number {
  if (count <= 0) return 0;
  const clamped = Math.min(1, Math.max(0, ratio));
  return Math.round(clamped * (count - 1));
}

export function linePath(points: ChartPoint[]): string {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'}${round(point.x)},${round(point.y)}`).join(' ');
}

export function areaPath(points: ChartPoint[], baseline: number): string {
  if (points.length === 0) return '';
  const first = points[0];
  const last = points[points.length - 1];
  return `${linePath(points)} L${round(last.x)},${round(baseline)} L${round(first.x)},${round(baseline)} Z`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Trims binary floating-point noise (0.30000000000000004 → 0.3). */
function clean(value: number): number {
  return Number.parseFloat(value.toPrecision(12));
}
