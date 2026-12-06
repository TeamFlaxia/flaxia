// Batched client telemetry for the habit loop. The server stores one row per
// event in D1 (`engagement_events`) so the feed can reward actual reading time
// and the profile/Arcade panels can render a daily series.

import { type ExperimentVariant, getExperimentVariant } from './experiment.ts';

export type EngagementKind =
  | 'impression'
  | 'post_view'
  | 'post_dwell'
  | 'like'
  | 'reload'
  | 'reply_open'
  | 'composer_focus'
  | 'post_submit'
  | 'revisit'
  | 'crowd_node_active_ms'
  | 'fl_round_completed'
  | 'fl_delta_uploaded'
  | 'fl_aggregate_applied';

interface QueuedEvent {
  kind: EngagementKind;
  targetId?: string;
  durationMs?: number;
  variant: ExperimentVariant;
}

const BATCH_DELAY_MS = 2000;
const MAX_BATCH_SIZE = 40;

class EngagementTracker {
  private queue: QueuedEvent[] = [];
  private timer: number | undefined;

  track(kind: EngagementKind, targetId?: string, durationMs?: number): void {
    if (typeof window === 'undefined') return;
    this.queue.push({
      kind,
      variant: getExperimentVariant(),
      ...(targetId ? { targetId } : {}),
      ...(typeof durationMs === 'number' && Number.isFinite(durationMs) ? { durationMs: Math.round(durationMs) } : {}),
    });

    if (this.queue.length >= MAX_BATCH_SIZE) {
      this.flush();
      return;
    }
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.flush(), BATCH_DELAY_MS);
  }

  flush(): void {
    if (typeof window === 'undefined' || this.queue.length === 0) return;
    if (this.timer) {
      window.clearTimeout(this.timer);
      this.timer = undefined;
    }

    const events = this.queue.splice(0, this.queue.length);
    const payload = JSON.stringify({ events });

    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      if (navigator.sendBeacon('/api/engagement/batch', blob)) return;
    }

    void fetch('/api/engagement/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      keepalive: true,
      body: payload,
    }).catch(() => {
      // Telemetry is best-effort; never block the UI on a failed batch.
    });
  }
}

export const engagementTracker = new EngagementTracker();

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => engagementTracker.flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') engagementTracker.flush();
  });
}

/**
 * Measures how long a card stays at least partially visible and reports the
 * accumulated time as `post_view`. This is the signal the recommender uses to
 * prefer posts that are actually read, not merely scrolled past.
 */
export function observeDwell(element: Element, postId: string, threshold = 0.35): () => void {
  if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') return () => {};

  let startedAt: number | null = null;
  let accumulated = 0;

  const commit = (): void => {
    if (startedAt !== null) {
      accumulated += performance.now() - startedAt;
      startedAt = null;
    }
    if (accumulated < 500) return;
    engagementTracker.track('post_view', postId, accumulated);
    accumulated = 0;
  };

  const observer = new IntersectionObserver(
    (entries) => {
      if (entries[0]?.isIntersecting) {
        if (startedAt === null) startedAt = performance.now();
      } else {
        commit();
      }
    },
    { threshold },
  );
  observer.observe(element);

  const onHide = (): void => {
    if (document.visibilityState === 'hidden') commit();
  };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', commit);

  return () => {
    commit();
    observer.disconnect();
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('pagehide', commit);
  };
}
