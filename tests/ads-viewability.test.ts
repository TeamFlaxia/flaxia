import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import {
  type IntersectionEntryLike,
  type IntersectionObserverInitLike,
  type IntersectionObserverLike,
  ViewabilityTracker,
  type VisibilityDocument,
} from '../packages/ads-sdk/src/index.ts';

interface Harness {
  tracker: ViewabilityTracker;
  element: Element;
  impressions: number;
  emit(ratio: number): void;
  setVisibility(state: 'visible' | 'hidden'): void;
  advance(ms: number): void;
}

function createHarness(threshold = 0.5, durationMs = 1000): Harness {
  let intersectionCallback: ((entries: readonly IntersectionEntryLike[]) => void) | null = null;
  const listeners = new Set<() => void>();
  let visibility: 'visible' | 'hidden' = 'visible';
  let nowMs = 0;
  let impressions = 0;

  const element = {} as Element;

  const observerFactory = (
    callback: (entries: readonly IntersectionEntryLike[]) => void,
    _options: IntersectionObserverInitLike,
  ): IntersectionObserverLike => {
    intersectionCallback = callback;
    return {
      observe: () => undefined,
      unobserve: () => undefined,
      disconnect: () => {
        intersectionCallback = null;
      },
    };
  };

  const documentLike: VisibilityDocument = {
    get visibilityState() {
      return visibility;
    },
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
  };

  const tracker = new ViewabilityTracker({
    threshold,
    durationMs,
    document: documentLike,
    observerFactory,
    now: () => nowMs,
    onViewable: () => {
      impressions += 1;
    },
  });

  return {
    tracker,
    element,
    get impressions() {
      return impressions;
    },
    emit(ratio: number): void {
      intersectionCallback?.([{ target: element, isIntersecting: ratio >= threshold, intersectionRatio: ratio }]);
    },
    setVisibility(state): void {
      visibility = state;
      for (const listener of [...listeners]) listener();
    },
    advance(ms): void {
      nowMs += ms;
      mock.timers.tick(ms);
    },
  };
}

afterEach(() => {
  mock.timers.reset();
});

describe('ads/viewability', () => {
  it('does not count 999ms of continuous visibility', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const harness = createHarness();
    harness.tracker.observe(harness.element);

    harness.emit(0.6);
    harness.advance(999);

    assert.equal(harness.impressions, 0);
  });

  it('counts one impression at exactly 1000ms', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const harness = createHarness();
    harness.tracker.observe(harness.element);

    harness.emit(0.6);
    harness.advance(1000);

    assert.equal(harness.impressions, 1);
  });

  it('ignores elements below the 50% threshold', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const harness = createHarness();
    harness.tracker.observe(harness.element);

    harness.emit(0.49);
    harness.advance(2000);

    assert.equal(harness.impressions, 0);
  });

  it('pauses the timer while the tab is hidden and resumes on return', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const harness = createHarness();
    harness.tracker.observe(harness.element);

    harness.emit(0.6);
    harness.advance(400);
    harness.setVisibility('hidden');
    harness.advance(5000);
    assert.equal(harness.impressions, 0);

    harness.setVisibility('visible');
    harness.advance(599);
    assert.equal(harness.impressions, 0);

    harness.advance(1);
    assert.equal(harness.impressions, 1);
  });

  it('does not start while the page is hidden', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const harness = createHarness();
    harness.tracker.observe(harness.element);

    harness.setVisibility('hidden');
    harness.emit(0.8);
    harness.advance(1500);
    assert.equal(harness.impressions, 0);

    harness.setVisibility('visible');
    harness.advance(1000);
    assert.equal(harness.impressions, 1);
  });

  it('fires only once per continuous viewing', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const harness = createHarness();
    harness.tracker.observe(harness.element);

    harness.emit(0.6);
    harness.advance(1000);
    harness.advance(5000);

    assert.equal(harness.impressions, 1);
  });
});
