<script lang="ts">
import { onMount } from 'svelte';
import { AD_FALLBACK, type TextAd } from '../../lib/ads/catalog.js';
import { AdsSession, type AdsSessionSnapshot } from '../../lib/ads/session.js';
import type { InterestLearningConsent } from '../../lib/ads-sdk/index.ts';
import { ViewabilityTracker } from '../../lib/ads-sdk/index.ts';

interface FeedPost {
  id: string;
  author: string;
  handle: string;
  initials: string;
  time: string;
  body: string;
}

const FEED: readonly FeedPost[] = [
  {
    id: 'p1',
    author: 'Mika Sato',
    handle: 'mika',
    initials: 'MS',
    time: '2m',
    body: 'Rebuilt my little plant shelf out of reclaimed wood this weekend. The monstera finally has room to stretch.',
  },
  {
    id: 'p2',
    author: 'Ren',
    handle: 'renbuilds',
    initials: 'R',
    time: '9m',
    body: 'Tiny tip for anyone sketching UI states: draw the empty and error states first. The happy path becomes obvious after.',
  },
  {
    id: 'p3',
    author: 'Aoi',
    handle: 'aoi',
    initials: 'A',
    time: '17m',
    body: 'Walked the long way home along the river and caught the last of the light. Ten minutes of nothing but birds.',
  },
  {
    id: 'p4',
    author: 'Toma',
    handle: 'toma',
    initials: 'T',
    time: '24m',
    body: 'Current reading stack: one essay collection, one field guide, one very silly mystery. Balanced diet.',
  },
];

const FEED_TOP = FEED.slice(0, 2);
const FEED_BOTTOM = FEED.slice(2);

let adElement: HTMLElement | null = $state(null);
let selectedAd: TextAd = $state(AD_FALLBACK);
let interestLearning: InterestLearningConsent = $state('unset');
let learning = $state(false);
let impressions = $state(0);
let summary = $state('No interests learned yet.');
let lastImpressionAt: string | null = $state(null);
let statusMessage = $state('');
let errorMessage = $state('');
let ready = $state(false);

let session: AdsSession | null = null;

function applySnapshot(snapshot: AdsSessionSnapshot): void {
  interestLearning = snapshot.interestLearning;
  learning = snapshot.learningEnabled;
  impressions = snapshot.impressions;
}

async function handleViewable(ad: TextAd): Promise<void> {
  if (!session) return;
  const snapshot = await session.recordView(ad);
  applySnapshot(snapshot);
  summary = session.summarize(snapshot.profile);
  lastImpressionAt = new Date().toLocaleTimeString();
}

async function handleAdClick(ad: TextAd): Promise<void> {
  if (!session) return;
  const snapshot = await session.recordClick(ad);
  applySnapshot(snapshot);
  summary = session.summarize(snapshot.profile);
  selectedAd = session.selectAd(snapshot.profile);
  statusMessage = `Noted locally: “${ad.headline}”. The next slot is reranked on this device.`;
}

async function handleLearningToggle(event: Event): Promise<void> {
  const input = event.currentTarget;
  if (!session || !(input instanceof HTMLInputElement)) return;
  const snapshot = await session.setLearning(input.checked);
  applySnapshot(snapshot);
  summary = session.summarize(snapshot.profile);
  statusMessage = input.checked ? 'Interest learning turned on.' : 'Interest learning turned off.';
}

async function decideConsent(granted: boolean): Promise<void> {
  if (!session) return;
  const snapshot = await session.setLearning(granted);
  applySnapshot(snapshot);
  summary = session.summarize(snapshot.profile);
  statusMessage = granted
    ? 'Interest learning is on. You can turn it off any time below.'
    : 'Interest learning stays off. Contextual ads keep working.';
}

async function handleDeleteAll(): Promise<void> {
  if (!session) return;
  const snapshot = await session.deleteAll();
  applySnapshot(snapshot);
  summary = session.summarize(null);
  selectedAd = session.selectAd(null);
  lastImpressionAt = null;
  statusMessage = 'All local data deleted. The profile and consent are gone from this browser.';
}

onMount(() => {
  void (async () => {
    try {
      const created = new AdsSession();
      const snapshot = await created.init();
      session = created;
      applySnapshot(snapshot);
      summary = created.summarize(snapshot.profile);
      selectedAd = created.selectAd(snapshot.profile);
      ready = true;
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : 'The local demo could not start.';
    }
  })();
});

$effect(() => {
  const target = adElement;
  const ad = selectedAd;
  if (!ready || !target) return;

  const tracker = new ViewabilityTracker({
    threshold: 0.5,
    durationMs: 1000,
    onViewable: () => {
      void handleViewable(ad);
    },
  });
  tracker.observe(target);

  return () => {
    tracker.disconnect();
  };
});
</script>

<svelte:head>
  <title>Privacy-first ads · Flaxia</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="ads-demo">
  <header class="page-head">
    <p class="eyebrow">Demo</p>
    <h1>Privacy-first ads</h1>
    <p class="lede">
      A sponsored slot ranked entirely on this device. No network requests, no cookies, no third-party scripts — the
      interest profile never leaves your browser.
    </p>
  </header>

  {#if errorMessage}
    <p class="notice error" role="alert">{errorMessage}</p>
  {/if}

  {#if ready && interestLearning === 'unset'}
    <section class="consent" aria-labelledby="consent-title">
      <h2 id="consent-title">Your choice</h2>
      <p>
        Contextual ads are always on — they only use the page you are viewing. Interest learning is opt-in: it keeps a
        tiny encrypted profile on this device so ads can get more relevant over time.
      </p>
      <div class="row">
        <button class="btn primary" type="button" onclick={() => void decideConsent(true)}>
          Allow interest learning
        </button>
        <button class="btn" type="button" onclick={() => void decideConsent(false)}>Keep it off</button>
      </div>
      <p class="hint">Either choice is stored only in this browser.</p>
    </section>
  {/if}

  <section class="feed" aria-label="Demo feed">
    {#each FEED_TOP as post (post.id)}
      <article class="post">
        <header class="post-head">
          <span class="avatar" aria-hidden="true">{post.initials}</span>
          <div class="byline">
            <strong>{post.author}</strong>
            <span>@{post.handle} · {post.time}</span>
          </div>
        </header>
        <p>{post.body}</p>
      </article>
    {/each}

    <aside class="ad" bind:this={adElement} aria-label="Sponsored">
      <span class="ad-label">Sponsored</span>
      <p class="ad-sponsor">{selectedAd.sponsor}</p>
      <h2>{selectedAd.headline}</h2>
      <p>{selectedAd.body}</p>
      <div class="ad-footer">
        <button class="btn primary" type="button" onclick={() => void handleAdClick(selectedAd)}>Learn more</button>
        <span class="hint">Ranked on this device</span>
      </div>
    </aside>

    {#each FEED_BOTTOM as post (post.id)}
      <article class="post">
        <header class="post-head">
          <span class="avatar" aria-hidden="true">{post.initials}</span>
          <div class="byline">
            <strong>{post.author}</strong>
            <span>@{post.handle} · {post.time}</span>
          </div>
        </header>
        <p>{post.body}</p>
      </article>
    {/each}
  </section>

  <section class="panel" aria-labelledby="privacy-title">
    <h2 id="privacy-title">Privacy panel</h2>

    <label class="toggle">
      <input type="checkbox" checked={learning} onchange={handleLearningToggle} disabled={!ready} />
      <span>Interest learning {learning ? 'on' : 'off'}</span>
    </label>

    <p class="summary">{summary}</p>

    <dl class="stats">
      <div>
        <dt>Viewable impressions</dt>
        <dd>{impressions}</dd>
      </div>
      <div>
        <dt>Consent</dt>
        <dd>{interestLearning}</dd>
      </div>
      <div>
        <dt>Last viewable</dt>
        <dd>{lastImpressionAt ?? '—'}</dd>
      </div>
    </dl>

    <p class="hint">
      An impression is counted only after the ad is at least 50% visible for one continuous second while this tab is in
      the foreground. Impressions never leave the page.
    </p>

    <button class="btn danger" type="button" onclick={() => void handleDeleteAll()} disabled={!ready}>
      Delete all local data
    </button>

    {#if statusMessage}
      <p class="notice" role="status">{statusMessage}</p>
    {/if}
  </section>
</main>

<style>
  .ads-demo {
    max-width: 620px;
    margin: 0 auto;
    padding: 24px 16px 64px;
    color: var(--text-primary);
    font-family: var(--font-sans);
  }

  .page-head {
    margin-bottom: 20px;
  }

  .eyebrow {
    margin: 0 0 6px;
    color: var(--accent-text);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: var(--tracking-wide);
    text-transform: uppercase;
  }

  h1 {
    margin: 0 0 8px;
    font-size: 28px;
    line-height: 1.2;
  }

  h2 {
    margin: 0 0 8px;
    font-size: 18px;
    line-height: 1.3;
  }

  .lede,
  .summary {
    margin: 0;
    color: var(--text-secondary);
    line-height: 1.55;
  }

  .consent,
  .panel {
    margin-bottom: 20px;
    padding: 16px;
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: var(--radius-card);
  }

  .consent p {
    margin: 0 0 12px;
    color: var(--text-secondary);
    line-height: 1.55;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .btn {
    padding: 8px 14px;
    color: var(--text-primary);
    font: inherit;
    font-size: 14px;
    background: var(--bg-tertiary);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-pill);
    cursor: pointer;
  }

  .btn:hover {
    background: var(--bg-hover);
  }

  .btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .btn:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .btn.primary {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }

  .btn.primary:hover {
    background: var(--accent-hover);
  }

  .btn.danger {
    color: var(--danger-text);
    background: var(--danger-soft);
    border-color: var(--danger);
  }

  .feed {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .post {
    padding: 14px 16px;
    background: var(--bg-primary);
    border: 1px solid var(--border);
    border-radius: var(--radius-card);
  }

  .post-head {
    display: flex;
    gap: 10px;
    align-items: center;
    margin-bottom: 8px;
  }

  .avatar {
    display: grid;
    flex: 0 0 auto;
    place-items: center;
    width: 36px;
    height: 36px;
    color: var(--text-secondary);
    font-size: 13px;
    font-weight: 700;
    background: var(--bg-tertiary);
    border-radius: var(--radius-pill);
  }

  .byline {
    display: flex;
    flex-direction: column;
    font-size: 13px;
    line-height: 1.3;
  }

  .byline span {
    color: var(--text-muted);
  }

  .post p {
    margin: 0;
    line-height: 1.55;
  }

  .ad {
    padding: 16px;
    background: var(--bg-secondary);
    border: 1px solid var(--accent);
    border-radius: var(--radius-card);
    box-shadow: var(--shadow-sm);
  }

  .ad-label {
    display: inline-block;
    margin-bottom: 8px;
    padding: 2px 8px;
    color: var(--accent-text);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: var(--tracking-wide);
    text-transform: uppercase;
    background: var(--accent-soft);
    border-radius: var(--radius-pill);
  }

  .ad-sponsor {
    margin: 0 0 4px;
    color: var(--text-muted);
    font-size: 13px;
  }

  .ad p {
    margin: 0 0 12px;
    color: var(--text-secondary);
    line-height: 1.55;
  }

  .ad-footer {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
  }

  .hint {
    color: var(--text-muted);
    font-size: 12px;
    line-height: 1.5;
  }

  .toggle {
    display: flex;
    gap: 8px;
    align-items: center;
    margin: 4px 0 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .toggle input {
    width: 18px;
    height: 18px;
    accent-color: var(--accent);
  }

  .summary {
    margin-bottom: 12px;
    font-size: 14px;
  }

  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 10px;
    margin: 0 0 12px;
  }

  .stats div {
    padding: 10px;
    background: var(--bg-tertiary);
    border-radius: var(--radius-md);
  }

  .stats dt {
    color: var(--text-muted);
    font-size: 12px;
  }

  .stats dd {
    margin: 2px 0 0;
    font-weight: 700;
  }

  .notice {
    margin: 12px 0 0;
    color: var(--text-secondary);
    font-size: 13px;
  }

  .notice.error {
    color: var(--danger-text);
  }
</style>
