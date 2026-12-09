// Pure interaction-event shaping for Arcade recommendations.
//
// The network flush lives in `events.ts`; this module stays importable from
// Node tests and owns the payload rules (skip detection, velocity, dwell).

export interface ArcadeEvent {
  postId: string;
  position: number;
  eventType: 'view' | 'fresh' | 'reply' | 'fullscreen' | 'share';
  dwellMs: number;
  swipeVelocity: number;
  didSkip: number;
  isFullscreen: number;
  gameType: string;
}

export interface ArcadeEventInput {
  postId: string;
  eventType: ArcadeEvent['eventType'];
  dwellMs: number;
  isFullscreen: number;
  gameType: string;
  position: number;
  swipeVelocity: number;
}

/** A view shorter than two seconds counts as a skip signal. */
export function viewSkipFlag(dwellMs: number): 0 | 1 {
  return dwellMs < 2000 ? 1 : 0;
}

export function createArcadeEvent(input: ArcadeEventInput): ArcadeEvent {
  return {
    postId: input.postId,
    position: Math.max(0, Math.round(input.position)),
    eventType: input.eventType,
    dwellMs: Math.max(0, Math.round(input.dwellMs)),
    swipeVelocity: Math.abs(input.swipeVelocity),
    didSkip: input.eventType === 'view' ? viewSkipFlag(input.dwellMs) : 0,
    isFullscreen: input.isFullscreen ? 1 : 0,
    gameType: input.gameType,
  };
}

/** Long dwells are a recommendation source; refresh the vault profile. */
export function shouldRefreshProfile(events: ReadonlyArray<Pick<ArcadeEvent, 'dwellMs'>>): boolean {
  return events.some((event) => event.dwellMs > 5000);
}

// --- View dwell clock --------------------------------------------------------
// Play time accumulates only while the Arcade page is visible: a background
// tab, a locked screen or a minimized app must not count as play time.

export interface DwellClock {
  accumulatedMs: number;
  startedAt: number | null;
}

export function startDwell(now: number): DwellClock {
  return { accumulatedMs: 0, startedAt: now };
}

/** Stops the clock, keeping the time accumulated so far. */
export function pauseDwell(clock: DwellClock, now: number): DwellClock {
  if (clock.startedAt === null) return clock;
  return { accumulatedMs: clock.accumulatedMs + Math.max(0, now - clock.startedAt), startedAt: null };
}

/** Restarts a paused clock. */
export function resumeDwell(clock: DwellClock, now: number): DwellClock {
  if (clock.startedAt !== null) return clock;
  return { accumulatedMs: clock.accumulatedMs, startedAt: now };
}

export function readDwell(clock: DwellClock, now: number): number {
  return clock.accumulatedMs + (clock.startedAt === null ? 0 : Math.max(0, now - clock.startedAt));
}
