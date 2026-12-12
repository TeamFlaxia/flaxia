<script lang="ts">
// Compact opt-in for interest learning. Contextual ads keep running either
// way; this only gates the on-device profile. The decision (including a
// dismissal) is persisted through the SDK consent store.
import { onMount } from 'svelte';
import { getTimelineAdsSession } from '../ads/timeline-client.ts';
import type { InterestLearningConsent } from '../ads-sdk/index.ts';
import { t } from '../i18n.ts';

let consent = $state<InterestLearningConsent | null>(null);
let busy = $state(false);
let hidden = $state(false);

onMount(() => {
  void (async () => {
    try {
      const session = await getTimelineAdsSession();
      consent = await session.getConsent();
    } catch {
      consent = null;
    }
  })();
});

async function decide(next: 'granted' | 'denied'): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const session = await getTimelineAdsSession();
    await session.setConsent(next);
    consent = next;
    hidden = true;
  } finally {
    busy = false;
  }
}
</script>

{#if !hidden && consent === 'unset'}
  <section class="ads-consent" aria-labelledby="ads-consent-title">
    <div class="ads-consent-copy">
      <h2 id="ads-consent-title">{t('ads_consent.title')}</h2>
      <p>{t('ads_consent.body')}</p>
    </div>
    <div class="ads-consent-actions">
      <button
        class="ads-consent-btn ads-consent-btn--primary"
        type="button"
        disabled={busy}
        onclick={() => void decide('granted')}
      >
        {t('ads_consent.allow')}
      </button>
      <button class="ads-consent-btn" type="button" disabled={busy} onclick={() => void decide('denied')}>
        {t('ads_consent.deny')}
      </button>
      <button
        class="ads-consent-dismiss"
        type="button"
        aria-label={t('ads_consent.dismiss')}
        disabled={busy}
        onclick={() => void decide('denied')}
      >
        ×
      </button>
    </div>
  </section>
{/if}

<style>
  .ads-consent {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
    margin: 0 0 12px;
    padding: 12px 14px;
    font-family: var(--font-sans);
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: var(--radius-card);
  }

  .ads-consent-copy {
    flex: 1 1 280px;
  }

  .ads-consent-copy h2 {
    margin: 0 0 4px;
    color: var(--text-primary);
    font-size: 14px;
    line-height: 1.3;
  }

  .ads-consent-copy p {
    margin: 0;
    color: var(--text-secondary);
    font-size: 13px;
    line-height: 1.5;
  }

  .ads-consent-actions {
    display: flex;
    flex: 0 0 auto;
    gap: 8px;
    align-items: center;
  }

  .ads-consent-btn {
    padding: 6px 12px;
    color: var(--text-primary);
    font: inherit;
    font-size: 13px;
    background: var(--bg-tertiary);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-pill);
    cursor: pointer;
  }

  .ads-consent-btn:hover {
    background: var(--bg-hover);
  }

  .ads-consent-btn:disabled,
  .ads-consent-dismiss:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .ads-consent-btn:focus-visible,
  .ads-consent-dismiss:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .ads-consent-btn--primary {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }

  .ads-consent-btn--primary:hover {
    background: var(--accent-hover);
  }

  .ads-consent-dismiss {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    color: var(--text-muted);
    font-size: 18px;
    line-height: 1;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--radius-pill);
    cursor: pointer;
  }

  .ads-consent-dismiss:hover {
    color: var(--text-primary);
    background: var(--bg-hover);
  }
</style>
