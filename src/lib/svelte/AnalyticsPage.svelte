<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedImports: Svelte markup reads these
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
import { onMount } from 'svelte';
import { areaPath, labelIndices, linePath, nearestIndex, niceScale, scaleTicks } from '../analytics-chart.ts';
import { formatCount } from '../format.ts';
import { t } from '../i18n.ts';

type Range = '7d' | '30d' | '90d';
type MetricKey = 'gamePlayMs' | 'impressions' | 'postDwellMs' | 'likes' | 'reloads' | 'crowdActiveMs';

interface Bucket {
  date: string;
  impressions: number;
  postDwellMs: number;
  gamePlayMs: number;
  gamePlays: number;
  likes: number;
  reloads: number;
  crowdActiveMs: number;
  flRounds: number;
}

interface VariantSummary {
  variant: string;
  impressions: number;
  postDwellMs: number;
  revisits: number;
  likes: number;
  reloads: number;
}

interface Analytics {
  range: Range;
  days: number;
  summary: Omit<Bucket, 'date'>;
  series: Bucket[];
  variants?: VariantSummary[];
}

interface Metric {
  key: MetricKey;
  labelKey: string;
  duration: boolean;
}

const ranges: Array<{ key: Range; labelKey: string }> = [
  { key: '7d', labelKey: 'analytics.range_7d' },
  { key: '30d', labelKey: 'analytics.range_30d' },
  { key: '90d', labelKey: 'analytics.range_90d' },
];

const metrics: Metric[] = [
  { key: 'gamePlayMs', labelKey: 'analytics.game_play', duration: true },
  { key: 'impressions', labelKey: 'analytics.impressions', duration: false },
  { key: 'postDwellMs', labelKey: 'analytics.post_dwell', duration: true },
  { key: 'likes', labelKey: 'analytics.likes', duration: false },
  { key: 'reloads', labelKey: 'analytics.reloads', duration: false },
  { key: 'crowdActiveMs', labelKey: 'analytics.crowd', duration: true },
];

const PLOT = { top: 14, right: 14, bottom: 26, left: 46 };
const CHART_HEIGHT_WIDE = 280;
const CHART_HEIGHT_NARROW = 200;

let data = $state<Analytics | null>(null);
let loading = $state(true);
let failed = $state(false);
let range = $state<Range>('7d');
let activeMetric = $state<MetricKey>('gamePlayMs');
let activeIndex = $state<number | null>(null);
let chartWidth = $state(0);

let activeMetricDef = $derived(metrics.find((metric) => metric.key === activeMetric) ?? metrics[0]);
let series = $derived(data?.series ?? []);
let chartHeight = $derived(chartWidth > 0 && chartWidth < 480 ? CHART_HEIGHT_NARROW : CHART_HEIGHT_WIDE);
let plotWidth = $derived(Math.max(0, chartWidth - PLOT.left - PLOT.right));
let plotHeight = $derived(Math.max(0, chartHeight - PLOT.top - PLOT.bottom));
let chartValues = $derived(series.map((bucket) => toChartValue(activeMetric, bucket[activeMetric])));
let scale = $derived(niceScale(Math.max(0, ...chartValues)));
let yTicks = $derived(scaleTicks(scale));
let points = $derived(chartValues.map((value, index) => ({ x: xAt(index), y: yAt(value) })));
let line = $derived(linePath(points));
let area = $derived(areaPath(points, PLOT.top + plotHeight));
let xTicks = $derived(labelIndices(series.length, Math.max(2, Math.floor(plotWidth / 72))));
let totalValue = $derived(data ? data.summary[activeMetric] : 0);
let activePoint = $derived.by(() => {
  if (activeIndex === null) return null;
  const bucket = series[activeIndex];
  const point = points[activeIndex];
  if (!bucket || !point) return null;
  return { date: bucket.date, value: bucket[activeMetric], plays: bucket.gamePlays ?? 0, ...point };
});
let tooltipStyle = $derived.by(() => {
  if (!activePoint) return '';
  const left = Math.min(Math.max(activePoint.x, 78), Math.max(78, chartWidth - 78));
  const below = activePoint.y < 72;
  return `left:${left}px;top:${activePoint.y + (below ? 14 : -12)}px;transform:translate(-50%, ${below ? '0' : '-100%'})`;
});
let announcement = $derived.by(() => {
  if (!activePoint) return '';
  const value = formatMetric(activeMetric, activePoint.value);
  const plays =
    activeMetric === 'gamePlayMs' ? ` · ${t('analytics.plays', { n: formatCount(activePoint.plays) })}` : '';
  return `${activePoint.date}: ${value}${plays}`;
});

async function load(): Promise<void> {
  loading = true;
  failed = false;
  try {
    const response = await fetch(`/api/me/analytics?range=${range}`, { credentials: 'include' });
    if (!response.ok) throw new Error(`analytics failed: ${response.status}`);
    data = (await response.json()) as Analytics;
  } catch {
    failed = true;
  } finally {
    loading = false;
  }
}

onMount(() => {
  void load();
});

function selectRange(next: Range): void {
  if (next === range) return;
  range = next;
  activeIndex = null;
  void load();
}

function selectMetric(key: MetricKey): void {
  if (key === activeMetric) return;
  activeMetric = key;
  activeIndex = null;
}

function onTabKeydown(event: KeyboardEvent, index: number): void {
  const last = metrics.length - 1;
  let next: number | null = null;
  switch (event.key) {
    case 'ArrowRight':
      next = index === last ? 0 : index + 1;
      break;
    case 'ArrowLeft':
      next = index === 0 ? last : index - 1;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = last;
      break;
    default:
      return;
  }
  event.preventDefault();
  const key = metrics[next].key;
  selectMetric(key);
  document.getElementById(`analytics-tab-${key}`)?.focus();
}

function onPointerMove(event: PointerEvent): void {
  if (series.length === 0 || plotWidth <= 0) return;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  activeIndex = nearestIndex((event.clientX - rect.left - PLOT.left) / plotWidth, series.length);
}

function clearActive(): void {
  activeIndex = null;
}

function onPointerLeave(event: PointerEvent): void {
  // A touch pointer leaves right after the tap; keep its readout until blur.
  if (event.pointerType === 'touch') return;
  activeIndex = null;
}

function onChartFocus(): void {
  if (activeIndex === null && series.length > 0) activeIndex = series.length - 1;
}

function onChartKeydown(event: KeyboardEvent): void {
  if (series.length === 0) return;
  const current = activeIndex ?? series.length - 1;
  let next: number;
  switch (event.key) {
    case 'ArrowLeft':
      next = Math.max(0, current - 1);
      break;
    case 'ArrowRight':
      next = Math.min(series.length - 1, current + 1);
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = series.length - 1;
      break;
    case 'Escape':
      activeIndex = null;
      return;
    default:
      return;
  }
  event.preventDefault();
  activeIndex = next;
}

function isDuration(key: MetricKey): boolean {
  return metrics.find((metric) => metric.key === key)?.duration ?? false;
}

function toChartValue(key: MetricKey, raw: number): number {
  return isDuration(key) ? raw / 60_000 : raw;
}

function xAt(index: number): number {
  const count = chartValues.length;
  if (count <= 1) return PLOT.left + plotWidth / 2;
  return PLOT.left + (index / (count - 1)) * plotWidth;
}

function yAt(value: number): number {
  return PLOT.top + plotHeight - (scale.top > 0 ? value / scale.top : 0) * plotHeight;
}

function xAnchor(index: number): 'start' | 'middle' | 'end' {
  if (index === 0) return 'start';
  if (index === series.length - 1) return 'end';
  return 'middle';
}

function formatAxis(value: number, duration: boolean): string {
  if (!duration) return formatCount(value);
  if (value === 0) return '0';
  if (value >= 10 || Number.isInteger(value)) return formatCount(Math.round(value));
  return value.toFixed(1);
}

function formatMetric(key: MetricKey, value: number): string {
  if (!isDuration(key)) return formatCount(value);
  if (value > 0 && value < 60_000) return t('analytics.seconds', { n: Math.round(value / 1000) });
  return t('analytics.minutes', { n: Math.round(value / 60_000) });
}

function minutes(ms: number): string {
  return t('analytics.minutes', { n: Math.round(ms / 60_000) });
}
</script>

<div class="analytics-page">
  <header class="analytics-header">
    <button
      type="button"
      class="analytics-back"
      aria-label={t('common.back')}
      onclick={() => window.history.back()}>←</button
    >
    <div class="analytics-heading">
      <h1>{t('analytics.title')}</h1>
      <p class="analytics-subtitle">{t('analytics.subtitle')}</p>
    </div>
    <div class="analytics-ranges" role="group" aria-label={t('analytics.range_label')}>
      {#each ranges as option (option.key)}
        <button
          type="button"
          class="analytics-range"
          class:analytics-range--active={range === option.key}
          aria-pressed={range === option.key}
          onclick={() => selectRange(option.key)}
        >{t(option.labelKey)}</button>
      {/each}
    </div>
  </header>

  {#if loading}
    <p class="analytics-message">{t('analytics.loading')}</p>
  {:else if failed}
    <div class="analytics-message analytics-message--error" role="alert">
      <span>{t('analytics.error')}</span>
      <button type="button" class="analytics-retry" onclick={() => void load()}>{t('analytics.retry')}</button>
    </div>
  {:else if data && data.series.length === 0}
    <p class="analytics-message">{t('analytics.empty')}</p>
  {:else if data}
    <dl class="analytics-stats">
      <div class="analytics-stat">
        <dt class="analytics-label">{t('analytics.game_play')}</dt>
        <dd class="analytics-value">{minutes(data.summary.gamePlayMs)}</dd>
      </div>
      <div class="analytics-stat">
        <dt class="analytics-label">{t('analytics.impressions')}</dt>
        <dd class="analytics-value">{formatCount(data.summary.impressions)}</dd>
      </div>
      <div class="analytics-stat">
        <dt class="analytics-label">{t('analytics.post_dwell')}</dt>
        <dd class="analytics-value">{minutes(data.summary.postDwellMs)}</dd>
      </div>
      <div class="analytics-stat">
        <dt class="analytics-label">{t('analytics.likes')}</dt>
        <dd class="analytics-value">{formatCount(data.summary.likes)}</dd>
      </div>
      <div class="analytics-stat">
        <dt class="analytics-label">{t('analytics.reloads')}</dt>
        <dd class="analytics-value">{formatCount(data.summary.reloads)}</dd>
      </div>
      <div class="analytics-stat">
        <dt class="analytics-label">{t('analytics.crowd')}</dt>
        <dd class="analytics-value">{minutes(data.summary.crowdActiveMs)}</dd>
      </div>
    </dl>

    {#if data.variants && data.variants.length > 1}
      <section class="analytics-section">
        <h2 class="analytics-section-title">{t('analytics.variants')}</h2>
        <ul class="analytics-variants">
          {#each data.variants as cohort (cohort.variant)}
            <li class="analytics-variant" class:analytics-variant--active={cohort.variant !== 'control'}>
              <strong>{cohort.variant}</strong>
              <span>{minutes(cohort.postDwellMs)}</span>
              <span>{formatCount(cohort.impressions)} {t('analytics.impressions')}</span>
              <span>{formatCount(cohort.revisits)} {t('analytics.revisits')}</span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <section class="analytics-section">
      <h2 class="analytics-section-title">{t('analytics.over_time')}</h2>
      <div class="analytics-tabs" role="tablist" aria-label={t('analytics.over_time')}>
        {#each metrics as metric, index (metric.key)}
          <button
            type="button"
            role="tab"
            id={`analytics-tab-${metric.key}`}
            class="analytics-tab"
            aria-selected={activeMetric === metric.key}
            tabindex={activeMetric === metric.key ? 0 : -1}
            onclick={() => selectMetric(metric.key)}
            onkeydown={(event) => onTabKeydown(event, index)}>{t(metric.labelKey)}</button
          >
        {/each}
      </div>
      <div
        class="analytics-chart-panel"
        role="tabpanel"
        id={`analytics-panel-${activeMetric}`}
        aria-labelledby={`analytics-tab-${activeMetric}`}
      >
        <figure class="analytics-chart">
          <figcaption class="analytics-chart-head">
            <span class="analytics-chart-title">
              {t(activeMetricDef.labelKey)}
              {#if activeMetricDef.duration}<span class="analytics-chart-unit">({t('analytics.unit_minutes')})</span>{/if}
            </span>
            <span class="analytics-chart-total">
              {t('analytics.total')}: <strong>{formatMetric(activeMetric, totalValue)}</strong>
            </span>
          </figcaption>
          {#if activeMetric === 'gamePlayMs'}
            <p class="analytics-chart-note">{t('analytics.others_plays')}</p>
          {/if}
          <div
            class="analytics-chart-canvas"
            bind:clientWidth={chartWidth}
            role="group"
            aria-label={t('analytics.chart_aria', { metric: t(activeMetricDef.labelKey) })}
            tabindex="0"
            onpointermove={onPointerMove}
            onpointerdown={onPointerMove}
            onpointerleave={onPointerLeave}
            onfocus={onChartFocus}
            onblur={clearActive}
            onkeydown={onChartKeydown}
          >
            {#if chartWidth > 0}
              <svg
                class="analytics-chart-svg"
                width={chartWidth}
                height={chartHeight}
                viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="analytics-area-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.28" />
                    <stop offset="100%" stop-color="var(--primary)" stop-opacity="0.02" />
                  </linearGradient>
                </defs>
                {#each yTicks as tick (tick)}
                  <line
                    class="analytics-grid-line"
                    x1={PLOT.left}
                    x2={PLOT.left + plotWidth}
                    y1={yAt(tick)}
                    y2={yAt(tick)}
                  />
                  <text
                    class="analytics-axis-label"
                    x={PLOT.left - 8}
                    y={yAt(tick)}
                    text-anchor="end"
                    dy="0.32em">{formatAxis(tick, activeMetricDef.duration)}</text
                  >
                {/each}
                {#each xTicks as index (index)}
                  <text
                    class="analytics-axis-label analytics-axis-label--x"
                    x={xAt(index)}
                    y={chartHeight - 6}
                    text-anchor={xAnchor(index)}>{series[index]?.date.slice(5) ?? ''}</text
                  >
                {/each}
                {#if points.length > 0}
                  <path class="analytics-area" d={area} fill="url(#analytics-area-fill)" />
                  <path class="analytics-line" d={line} />
                {/if}
                {#if activePoint}
                  <line
                    class="analytics-crosshair"
                    x1={activePoint.x}
                    x2={activePoint.x}
                    y1={PLOT.top}
                    y2={PLOT.top + plotHeight}
                  />
                  <circle class="analytics-dot" cx={activePoint.x} cy={activePoint.y} r="4.5" />
                {/if}
              </svg>
              {#if activePoint}
                <div class="analytics-tooltip" style={tooltipStyle} aria-hidden="true">
                  <time datetime={activePoint.date}>{activePoint.date}</time>
                  <strong>{formatMetric(activeMetric, activePoint.value)}</strong>
                  {#if activeMetric === 'gamePlayMs'}
                    <span>{t('analytics.plays', { n: formatCount(activePoint.plays) })}</span>
                  {/if}
                </div>
              {/if}
            {/if}
            <span class="analytics-sr-only" aria-live="polite">{announcement}</span>
          </div>
          <p class="analytics-chart-hint">{t('analytics.chart_hint')}</p>
        </figure>
      </div>
    </section>

    <details class="analytics-data">
      <summary>{t('analytics.daily_data')}</summary>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div class="analytics-table-wrap" tabindex="0" role="region" aria-label={t('analytics.daily_data')}>
        <table>
          <caption>{t('analytics.daily_data')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('analytics.date')}</th>
              <th scope="col">{t('analytics.impressions')}</th>
              <th scope="col">{t('analytics.post_dwell')}</th>
              <th scope="col">{t('analytics.game_play')}</th>
              <th scope="col">{t('analytics.likes')}</th>
              <th scope="col">{t('analytics.reloads')}</th>
            </tr>
          </thead>
          <tbody>
            {#each data.series as bucket (bucket.date)}
              <tr>
                <th scope="row"><time datetime={bucket.date}>{bucket.date}</time></th>
                <td>{formatCount(bucket.impressions)}</td>
                <td>{minutes(bucket.postDwellMs)}</td>
                <td>{minutes(bucket.gamePlayMs)}</td>
                <td>{formatCount(bucket.likes)}</td>
                <td>{formatCount(bucket.reloads)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </details>
  {/if}
</div>

<style>
  .analytics-page {
    container: analytics / inline-size;
    width: 100%;
    min-width: 0;
    padding: 1rem 1.25rem 2rem;
    color: var(--text-primary);
  }

  .analytics-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem 0.75rem;
    padding-bottom: 0.85rem;
    border-bottom: 1px solid var(--border);
  }

  .analytics-back {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 32px;
    min-height: 32px;
    padding: 0 0.4rem;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    color: var(--text-secondary);
    font-size: 15px;
    cursor: pointer;
  }

  .analytics-back:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .analytics-heading {
    min-width: 0;
    flex: 1 1 auto;
  }

  .analytics-heading h1 {
    margin: 0;
    font-size: 1.15rem;
    font-weight: 650;
    letter-spacing: -0.01em;
    text-wrap: balance;
  }

  .analytics-subtitle {
    margin: 0.15rem 0 0;
    color: var(--text-muted);
    font-size: 12px;
    line-height: 1.4;
    text-wrap: pretty;
  }

  .analytics-ranges {
    display: inline-flex;
    gap: 2px;
    flex: none;
  }

  .analytics-range {
    min-height: 32px;
    padding: 0 0.6rem;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 11.5px;
    cursor: pointer;
  }

  .analytics-range:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .analytics-range--active {
    background: var(--primary);
    border-color: var(--primary);
    color: var(--primary-fg);
  }

  .analytics-stats {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.5rem;
    margin: 0.9rem 0 0;
  }

  .analytics-stat {
    display: flex;
    flex-direction: column-reverse;
    gap: 0.1rem;
    min-width: 0;
    padding: 0.5rem 0.6rem;
    background: var(--bg-secondary);
    border-radius: var(--radius-md);
  }

  .analytics-value {
    margin: 0;
    color: var(--text-primary);
    font-size: 17px;
    font-weight: 650;
    font-variant-numeric: tabular-nums;
  }

  .analytics-label {
    color: var(--text-muted);
    font-size: 10.5px;
    line-height: 1.3;
  }

  .analytics-section {
    margin-top: 1.1rem;
  }

  .analytics-section-title {
    margin: 0 0 0.45rem;
    color: var(--text-secondary);
    font-size: 10.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .analytics-variants {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .analytics-variant {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.35rem;
    padding: 0.25rem 0.5rem;
    background: var(--bg-secondary);
    border-radius: var(--radius-pill);
    color: var(--text-secondary);
    font-size: 10.5px;
  }

  .analytics-variant strong {
    color: var(--text-primary);
    font-weight: 600;
  }

  .analytics-variant--active {
    background: var(--accent-soft);
  }

  .analytics-tabs {
    display: flex;
    gap: 0.1rem;
    margin-bottom: 0.55rem;
    overflow-x: auto;
    border-bottom: 1px solid var(--border);
    scrollbar-width: none;
  }

  .analytics-tabs::-webkit-scrollbar {
    display: none;
  }

  .analytics-tab {
    position: relative;
    flex: none;
    min-height: 34px;
    padding: 0 0.7rem;
    background: transparent;
    border: 0;
    color: var(--text-muted);
    font-family: var(--font-sans);
    font-size: 11.5px;
    white-space: nowrap;
    cursor: pointer;
  }

  .analytics-tab:hover {
    color: var(--text-primary);
  }

  .analytics-tab[aria-selected='true'] {
    color: var(--text-primary);
  }

  .analytics-tab[aria-selected='true']::after {
    content: '';
    position: absolute;
    inset: auto 0 0;
    border-block-end: 3px solid var(--primary);
  }

  .analytics-chart {
    margin: 0;
    padding: 0.7rem 0.8rem 0.5rem;
    background: var(--bg-secondary);
    border-radius: var(--radius-md);
  }

  .analytics-chart-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.3rem 0.75rem;
  }

  .analytics-chart-title {
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 600;
  }

  .analytics-chart-unit {
    color: var(--text-muted);
    font-weight: 400;
  }

  .analytics-chart-total {
    color: var(--text-muted);
    font-size: 11px;
  }

  .analytics-chart-total strong {
    color: var(--text-primary);
    font-size: 15px;
    font-variant-numeric: tabular-nums;
  }

  .analytics-chart-note {
    margin: 0.15rem 0 0;
    color: var(--text-muted);
    font-size: 10.5px;
    line-height: 1.4;
  }

  .analytics-chart-canvas {
    position: relative;
    margin-top: 0.35rem;
    border-radius: var(--radius-sm);
    outline-offset: 2px;
    touch-action: pan-y;
  }

  .analytics-chart-canvas:focus-visible {
    outline: 2px solid var(--primary);
  }

  .analytics-chart-svg {
    display: block;
    overflow: visible;
  }

  .analytics-grid-line {
    stroke: var(--border);
    stroke-width: 1;
  }

  .analytics-axis-label {
    fill: var(--text-muted);
    font-family: var(--font-sans);
    font-size: 9.5px;
    font-variant-numeric: tabular-nums;
  }

  .analytics-axis-label--x {
    font-size: 9px;
  }

  .analytics-line {
    fill: none;
    stroke: var(--primary);
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .analytics-crosshair {
    stroke: var(--text-muted);
    stroke-width: 1;
    stroke-dasharray: 3 3;
    opacity: 0.6;
  }

  .analytics-dot {
    fill: var(--primary);
    stroke: var(--bg-secondary);
    stroke-width: 2;
  }

  .analytics-tooltip {
    position: absolute;
    z-index: 2;
    display: flex;
    flex-direction: column;
    gap: 0.05rem;
    min-width: 84px;
    padding: 0.35rem 0.5rem;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow-md);
    color: var(--text-muted);
    font-size: 10.5px;
    white-space: nowrap;
    pointer-events: none;
  }

  .analytics-tooltip strong {
    color: var(--text-primary);
    font-size: 12.5px;
    font-variant-numeric: tabular-nums;
  }

  .analytics-chart-hint {
    margin: 0.35rem 0 0;
    color: var(--text-muted);
    font-size: 10px;
  }

  .analytics-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    white-space: nowrap;
    clip-path: inset(50%);
  }

  .analytics-data {
    margin-top: 1.1rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 0.5rem 0.65rem;
  }

  .analytics-data summary {
    color: var(--text-secondary);
    font-size: 12px;
    cursor: pointer;
  }

  .analytics-table-wrap {
    margin-top: 0.5rem;
    overflow-x: auto;
  }

  .analytics-data table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
  }

  .analytics-data caption {
    padding: 0.2rem 0 0.4rem;
    color: var(--text-muted);
    font-size: 10.5px;
    text-align: left;
  }

  .analytics-data th,
  .analytics-data td {
    padding: 0.3rem 0.45rem;
    border-bottom: 1px solid var(--border);
    text-align: right;
    white-space: nowrap;
  }

  .analytics-data tr > :first-child {
    text-align: left;
  }

  .analytics-data thead th {
    color: var(--text-muted);
    font-size: 10.5px;
    font-weight: 500;
  }

  .analytics-data tbody th {
    color: var(--text-secondary);
    font-weight: 500;
  }

  .analytics-message {
    margin: 0.9rem 0 0;
    color: var(--text-muted);
    font-size: 12.5px;
  }

  .analytics-message--error {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    color: var(--danger);
  }

  .analytics-retry {
    min-height: 28px;
    padding: 0 0.55rem;
    background: transparent;
    border: 1px solid currentColor;
    border-radius: var(--radius-pill);
    color: inherit;
    font-family: var(--font-sans);
    font-size: 11px;
    cursor: pointer;
  }

  @container analytics (min-width: 560px) {
    .analytics-stats {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }

  @media (pointer: coarse) {
    .analytics-back,
    .analytics-range,
    .analytics-tab,
    .analytics-retry {
      min-height: 44px;
    }
    .analytics-range {
      padding: 0 0.75rem;
    }
  }
</style>
