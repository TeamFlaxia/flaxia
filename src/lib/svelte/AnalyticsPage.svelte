<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedImports: Svelte markup reads these
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
import { onMount } from 'svelte';
import { formatCount } from '../format.ts';
import { t } from '../i18n.ts';

type Range = '7d' | '30d' | '90d';

interface Bucket {
  date: string;
  impressions: number;
  postDwellMs: number;
  gamePlayMs: number;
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

const ranges: Array<{ key: Range; labelKey: string }> = [
  { key: '7d', labelKey: 'analytics.range_7d' },
  { key: '30d', labelKey: 'analytics.range_30d' },
  { key: '90d', labelKey: 'analytics.range_90d' },
];

let data = $state<Analytics | null>(null);
let loading = $state(true);
let failed = $state(false);
let range = $state<Range>('7d');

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
  void load();
}

function minutes(ms: number): string {
  return t('analytics.minutes', { n: Math.round(ms / 60_000) });
}

function sparkline(values: number[], width = 260, height = 56): string {
  if (values.length === 0) return `0,${height} ${width},${height}`;
  const max = Math.max(...values, 1);
  const step = values.length > 1 ? width / (values.length - 1) : width;
  return values
    .map((value, index) => {
      const x = Math.round(index * step * 100) / 100;
      const y = Math.round((height - (value / max) * (height - 4) - 2) * 100) / 100;
      return `${x},${y}`;
    })
    .join(' ');
}

function attentionSeries(buckets: Bucket[]): number[] {
  return buckets.map((bucket) => bucket.postDwellMs + bucket.gamePlayMs);
}

function reachSeries(buckets: Bucket[]): number[] {
  return buckets.map((bucket) => bucket.impressions);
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
        <dt class="analytics-label">{t('analytics.impressions')}</dt>
        <dd class="analytics-value">{formatCount(data.summary.impressions)}</dd>
      </div>
      <div class="analytics-stat">
        <dt class="analytics-label">{t('analytics.post_dwell')}</dt>
        <dd class="analytics-value">{minutes(data.summary.postDwellMs)}</dd>
      </div>
      <div class="analytics-stat">
        <dt class="analytics-label">{t('analytics.game_play')}</dt>
        <dd class="analytics-value">{minutes(data.summary.gamePlayMs)}</dd>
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
      <div class="analytics-charts">
        <figure class="analytics-chart">
          <figcaption>{t('analytics.reach')}</figcaption>
          <svg viewBox="0 0 260 56" role="img" aria-label={t('analytics.reach')} preserveAspectRatio="none">
            <polyline points={sparkline(reachSeries(data.series))} />
          </svg>
        </figure>
        <figure class="analytics-chart">
          <figcaption>{t('analytics.attention')}</figcaption>
          <svg viewBox="0 0 260 56" role="img" aria-label={t('analytics.attention')} preserveAspectRatio="none">
            <polyline points={sparkline(attentionSeries(data.series))} />
          </svg>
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

  .analytics-charts {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.6rem;
  }

  .analytics-chart {
    margin: 0;
    padding: 0.5rem 0.6rem 0.3rem;
    background: var(--bg-secondary);
    border-radius: var(--radius-md);
  }

  .analytics-chart figcaption {
    color: var(--text-muted);
    font-size: 10.5px;
  }

  .analytics-chart svg {
    display: block;
    width: 100%;
    height: 56px;
    margin-top: 0.2rem;
  }

  .analytics-chart polyline {
    fill: none;
    stroke: var(--primary);
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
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
    .analytics-charts {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (pointer: coarse) {
    .analytics-back,
    .analytics-range,
    .analytics-retry {
      min-height: 44px;
    }
    .analytics-range {
      padding: 0 0.75rem;
    }
  }
</style>
