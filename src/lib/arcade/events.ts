// Batched Arcade interaction events. The pure shaping rules live in
// `events-core.ts`; this module owns the session, dwell clock and keepalive flush.
import type { Game } from '../../types/game.js';
import { markRecommendationProfileDirty } from '../vault/recommendation-profile.js';
import {
  type ArcadeEvent,
  createArcadeEvent,
  type DwellClock,
  pauseDwell,
  readDwell,
  resumeDwell,
  shouldRefreshProfile,
  startDwell,
} from './events-core.ts';

interface TrackerOptions {
  fetchImpl?: typeof fetch;
  /** Milliseconds between flushes; production uses 5s. */
  flushIntervalMs?: number;
  /** Monotonic clock, injectable for tests. */
  now?: () => number;
}

export class ArcadeEventTracker {
  readonly sessionId: string;
  entryFullscreen = false;

  private readonly fetchImpl: typeof fetch;
  private readonly flushIntervalMs: number;
  private readonly now: () => number;
  private readonly pending: ArcadeEvent[] = [];
  private timer: number | null = null;
  private destroyed = false;
  private dwell: DwellClock = { accumulatedMs: 0, startedAt: null };
  private viewing: { game: Game; position: number } | null = null;

  constructor(options: TrackerOptions = {}) {
    this.sessionId = crypto.randomUUID();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.flushIntervalMs = options.flushIntervalMs ?? 5000;
    this.now = options.now ?? (() => performance.now());
    window.addEventListener('beforeunload', this.handleUnload);
    window.addEventListener('pagehide', this.handleUnload);
    document.addEventListener('visibilitychange', this.handleVisibility);
  }

  markEntry(game: Game, position: number, fullscreen: boolean): void {
    this.viewing = { game, position };
    this.entryFullscreen = fullscreen;
    this.dwell = startDwell(this.now());
    if (this.isHidden()) this.dwell = pauseDwell(this.dwell, this.now());
  }

  recordView(swipeVelocity: number): void {
    this.commitView(swipeVelocity);
  }

  push(
    game: Game,
    eventType: ArcadeEvent['eventType'],
    position: number,
    swipeVelocity: number,
    dwellMs = this.viewDwell(),
    fullscreen = this.entryFullscreen,
  ): void {
    if (this.destroyed) return;
    this.pending.push(
      createArcadeEvent({
        postId: game.postId,
        eventType,
        dwellMs,
        isFullscreen: fullscreen ? 1 : 0,
        gameType: game.type,
        position,
        swipeVelocity,
      }),
    );
    this.scheduleFlush();
  }

  async flush(): Promise<void> {
    if (this.pending.length === 0) return;
    const batch = this.pending.splice(0);
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      const response = await this.fetchImpl('/api/games/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        keepalive: true,
        body: JSON.stringify({ sessionId: this.sessionId, events: batch }),
      });
      if (response.ok && shouldRefreshProfile(batch)) {
        markRecommendationProfileDirty();
      }
    } catch {
      // Interaction data is non-critical.
    }
  }

  destroy(): void {
    // A view that is still open when the page goes away must still be counted.
    this.commitView();
    this.destroyed = true;
    window.removeEventListener('beforeunload', this.handleUnload);
    window.removeEventListener('pagehide', this.handleUnload);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    void this.flush();
  }

  private commitView(swipeVelocity = 0): void {
    const viewing = this.viewing;
    if (!viewing || this.destroyed) return;
    this.viewing = null;
    const dwellMs = readDwell(this.dwell, this.now());
    this.dwell = { accumulatedMs: 0, startedAt: null };
    this.push(viewing.game, 'view', viewing.position, swipeVelocity, dwellMs, this.entryFullscreen);
  }

  private viewDwell(): number {
    return this.viewing ? readDwell(this.dwell, this.now()) : 0;
  }

  private isHidden(): boolean {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  private readonly handleUnload = (): void => {
    this.commitView();
    void this.flush();
  };

  private readonly handleVisibility = (): void => {
    if (this.destroyed) return;
    if (this.isHidden()) {
      this.dwell = pauseDwell(this.dwell, this.now());
      return;
    }
    if (this.viewing) this.dwell = resumeDwell(this.dwell, this.now());
  };

  private scheduleFlush(): void {
    if (this.timer !== null || this.destroyed) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.flushIntervalMs);
  }
}
