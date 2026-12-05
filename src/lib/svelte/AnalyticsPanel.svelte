<script lang="ts">
import { onMount } from 'svelte';
import { formatCount } from '../format.ts';
import { t } from '../i18n.ts';

interface Props {
  compact?: boolean;
  variant?: 'profile' | 'arcade';
}

let { compact = false, variant = 'profile' }: Props = $props();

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
let open = $state(!compact);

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

<section
  class="analytics-panel"
  class:analytics-panel--compact={compact}
  aria-label={t('analytics.title')}
  data-variant={variant}
>
  <header class="analytics-head">
    <div class="analytics-heading">
      <h2 class="analytics-title">{t('analytics.title')}</h2>
      <p class="analytics-subtitle">{t('analytics.subtitle')}</p>
    </div>
    <div class="analytics-actions">
      {#if compact}
        <button
          type="button"
          class="analytics-toggle"
          aria-expanded={open}
          onclick={() => (open = !open)}
        >{open ? t('analytics.close') : t('analytics.open')}</button>
      {/if}
      <div class="analytics-ranges" role="group" aria-label={t('analytics.title')}>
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
    </div>
  </header>

  {#if open}
    {#if loading}
      <p class="analytics-message">{t('analytics.loading')}</p>
    {:else if failed}
      <p class="analytics-message analytics-message--error">{t('analytics.error')}</p>
    {:else if data && data.series.length === 0}
      <p class="analytics-message">{t('analytics.empty')}</p>
    {:else if data}
      <div class="analytics-stats">
        <div class="analytics-stat">
          <span class="analytics-value">{formatCount(data.summary.impressions)}</span>
          <span class="analytics-label">{t('analytics.impressions')}</span>
        </div>
        <div class="analytics-stat">
          <span class="analytics-value">{minutes(data.summary.postDwellMs)}</span>
          <span class="analytics-label">{t('analytics.post_dwell')}</span>
        </div>
        <div class="analytics-stat">
          <span class="analytics-value">{minutes(data.summary.gamePlayMs)}</span>
          <span class="analytics-label">{t('analytics.game_play')}</span>
        </div>
        <div class="analytics-stat">
          <span class="analytics-value">{formatCount(data.summary.likes)}</span>
          <span class="analytics-label">{t('analytics.likes')}</span>
        </div>
        <div class="analytics-stat">
          <span class="analytics-value">{formatCount(data.summary.reloads)}</span>
          <span class="analytics-label">{t('analytics.reloads')}</span>
        </div>
        <div class="analytics-stat">
          <span class="analytics-value">{minutes(data.summary.crowdActiveMs)}</span>
          <span class="analytics-label">{t('analytics.crowd')}</span>
        </div>
      </div>

      {#if data.variants && data.variants.length > 1}
        <div class="analytics-variants" aria-label={t('analytics.variants')}>
          <span class="analytics-variants-label">{t('analytics.variants')}</span>
          {#each data.variants as cohort (cohort.variant)}
            <span class="analytics-variant" class:analytics-variant--active={cohort.variant !== 'control'}>
              <strong>{cohort.variant}</strong>
              <span>{minutes(cohort.postDwellMs)}</span>
              <span>{formatCount(cohort.impressions)} {t('analytics.impressions')}</span>
              <span>{formatCount(cohort.revisits)} {t('analytics.revisits')}</span>
            </span>
          {/each}
        </div>
      {/if}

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
    {/if}
  {/if}
</section>

<style>
  .analytics-panel {
    margin: 0.75rem 0.75rem 1rem;
    padding: 0.9rem 1rem;
    background: var(--bg-primary);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
  }

  .analytics-panel--compact {
    margin: 0.35rem 0.75rem 0.5rem;
    padding: 0.55rem 0.75rem;
  }

  .analytics-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.75rem;
  }

  .analytics-heading {
    min-width: 0;
  }

  .analytics-title {
    margin: 0;
    color: var(--text-primary);
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }

  .analytics-subtitle {
    margin: 0.15rem 0 0;
    color: var(--text-muted);
    font-size: 11.5px;
    line-height: 1.4;
  }

  .analytics-actions {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex: none;
  }

  .analytics-toggle,
  .analytics-range {
    height: 26px;
    padding: 0 0.5rem;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 11px;
    cursor: pointer;
  }

  .analytics-toggle:hover,
  .analytics-range:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .analytics-ranges {
    display: inline-flex;
    gap: 2px;
  }

  .analytics-range--active {
    background: var(--primary);
    border-color: var(--primary);
    color: var(--primary-fg);
  }

  .analytics-stats {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.5rem;
    margin-top: 0.7rem;
  }

  .analytics-stat {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    padding: 0.45rem 0.55rem;
    background: var(--bg-secondary);
    border-radius: var(--radius-md);
  }

  .analytics-value {
    color: var(--text-primary);
    font-size: 15px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .analytics-label {
    color: var(--text-muted);
    font-size: 10.5px;
    line-height: 1.3;
  }

  .analytics-variants {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    margin-top: 0.7rem;
    padding-top: 0.6rem;
    border-top: 1px solid var(--border);
  }

  .analytics-variants-label {
    color: var(--text-muted);
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .analytics-variant {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.35rem;
    padding: 0.2rem 0.45rem;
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
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.6rem;
    margin-top: 0.7rem;
  }

  .analytics-chart {
    margin: 0;
    padding: 0.4rem 0.5rem 0.2rem;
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

  .analytics-message {
    margin: 0.7rem 0 0;
    color: var(--text-muted);
    font-size: 12px;
  }

  .analytics-message--error {
    color: var(--danger);
  }

  @media (max-width: 640px) {
    .analytics-stats {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .analytics-charts {
      grid-template-columns: 1fr;
    }
  }
</style>
