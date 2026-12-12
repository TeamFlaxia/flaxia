// ─────────────────────────────────────────────────────────────────────────────
// VENDORED COPY — do not edit by hand.
// Source: flaxia-ads/packages/client-sdk/src/viewability/viewability.ts
// Synced for the privacy-first ads demo. Re-sync from the upstream package.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Viewable-impression tracking. An impression is counted only when an element
 * is at least 50% visible (IntersectionObserver) and the page is visible
 * (Page Visibility API) continuously for at least one second.
 */

export interface IntersectionEntryLike {
  target: Element;
  isIntersecting: boolean;
  intersectionRatio: number;
}

export interface IntersectionObserverLike {
  observe(target: Element): void;
  unobserve(target: Element): void;
  disconnect(): void;
}

export interface IntersectionObserverInitLike {
  threshold?: number | number[];
  root?: Element | Document | null;
  rootMargin?: string;
}

export type ObserverFactory = (
  callback: (entries: readonly IntersectionEntryLike[]) => void,
  options: IntersectionObserverInitLike,
) => IntersectionObserverLike;

/** Minimal surface of `document` used for visibility tracking. */
export interface VisibilityDocument {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface ViewableImpression {
  element: Element;
  id?: string;
  visibleRatio: number;
  visibleMs: number;
  timestamp: number;
}

export interface ViewabilityOptions {
  onViewable: (impression: ViewableImpression) => void;
  /** Fraction of the element that must be visible, default 0.5. */
  threshold?: number;
  /** Continuous visible time required, default 1000ms. */
  durationMs?: number;
  document?: VisibilityDocument;
  observerFactory?: ObserverFactory;
  now?: () => number;
}

interface ElementState {
  element: Element;
  id?: string;
  ratio: number;
  intersecting: boolean;
  elapsedMs: number;
  startedAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  fired: boolean;
}

function defaultObserverFactory(
  callback: (entries: readonly IntersectionEntryLike[]) => void,
  options: IntersectionObserverInitLike,
): IntersectionObserverLike {
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    throw new Error('IntersectionObserver is unavailable; pass options.observerFactory');
  }

  const observer = new IntersectionObserver(
    (entries) => {
      callback(
        entries.map((entry) => ({
          target: entry.target,
          isIntersecting: entry.isIntersecting,
          intersectionRatio: entry.intersectionRatio,
        })),
      );
    },
    { threshold: options.threshold },
  );

  return {
    observe: (target) => observer.observe(target),
    unobserve: (target) => observer.unobserve(target),
    disconnect: () => observer.disconnect(),
  };
}

function resolveDocument(): VisibilityDocument {
  const doc = globalThis.document;
  if (!doc) {
    throw new Error('document is unavailable; pass options.document');
  }

  return {
    get visibilityState() {
      return doc.visibilityState;
    },
    addEventListener: (type, listener) => {
      doc.addEventListener(type, listener);
    },
    removeEventListener: (type, listener) => {
      doc.removeEventListener(type, listener);
    },
  };
}

export class ViewabilityTracker {
  private readonly states = new Map<Element, ElementState>();
  private readonly observer: IntersectionObserverLike;
  private readonly doc: VisibilityDocument;
  private readonly onViewable: (impression: ViewableImpression) => void;
  private readonly threshold: number;
  private readonly durationMs: number;
  private readonly now: () => number;
  private readonly visibilityListener = (): void => {
    this.handleVisibilityChange();
  };
  private disconnected = false;

  constructor(options: ViewabilityOptions) {
    this.threshold = options.threshold ?? 0.5;
    this.durationMs = options.durationMs ?? 1000;
    this.now = options.now ?? (() => Date.now());
    this.doc = options.document ?? resolveDocument();
    this.onViewable = options.onViewable;

    const factory = options.observerFactory ?? defaultObserverFactory;
    this.observer = factory((entries) => this.handleIntersections(entries), {
      threshold: [this.threshold],
    });
    this.doc.addEventListener('visibilitychange', this.visibilityListener);
  }

  observe(element: Element, id?: string): void {
    if (this.disconnected) return;

    const existing = this.states.get(element);
    if (existing) {
      existing.id = id ?? existing.id;
      return;
    }

    this.states.set(element, {
      element,
      id,
      ratio: 0,
      intersecting: false,
      elapsedMs: 0,
      startedAt: null,
      timer: null,
      fired: false,
    });
    this.observer.observe(element);
  }

  unobserve(element: Element): void {
    const state = this.states.get(element);
    if (!state) return;

    this.cancelTimer(state);
    this.states.delete(element);
    this.observer.unobserve(element);
  }

  disconnect(): void {
    if (this.disconnected) return;
    this.disconnected = true;

    for (const state of this.states.values()) {
      this.cancelTimer(state);
    }
    this.states.clear();
    this.observer.disconnect();
    this.doc.removeEventListener('visibilitychange', this.visibilityListener);
  }

  private pageVisible(): boolean {
    return this.doc.visibilityState === 'visible';
  }

  private handleIntersections(entries: readonly IntersectionEntryLike[]): void {
    if (this.disconnected) return;

    for (const entry of entries) {
      const state = this.states.get(entry.target);
      if (!state) continue;

      state.ratio = entry.intersectionRatio;
      state.intersecting = entry.isIntersecting;

      if (!entry.isIntersecting || entry.intersectionRatio < this.threshold) {
        this.reset(state);
      } else {
        this.arm(state);
      }
    }
  }

  private reset(state: ElementState): void {
    this.cancelTimer(state);
    state.elapsedMs = 0;
    state.startedAt = null;
    state.fired = false;
  }

  private cancelTimer(state: ElementState): void {
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  }

  private arm(state: ElementState): void {
    if (this.disconnected || state.fired || state.timer !== null) return;
    if (!this.pageVisible()) return;

    const remaining = this.durationMs - state.elapsedMs;
    if (remaining <= 0) {
      this.fire(state);
      return;
    }

    state.startedAt = this.now();
    state.timer = setTimeout(() => {
      state.timer = null;
      state.startedAt = null;
      this.fire(state);
    }, remaining);
  }

  private fire(state: ElementState): void {
    this.cancelTimer(state);
    state.startedAt = null;
    state.elapsedMs = this.durationMs;
    state.fired = true;

    this.onViewable({
      element: state.element,
      id: state.id,
      visibleRatio: state.ratio,
      visibleMs: this.durationMs,
      timestamp: this.now(),
    });
  }

  private handleVisibilityChange(): void {
    if (this.disconnected) return;

    if (!this.pageVisible()) {
      const now = this.now();
      for (const state of this.states.values()) {
        if (state.timer === null) continue;
        if (state.startedAt !== null) {
          state.elapsedMs += now - state.startedAt;
          state.startedAt = null;
        }
        clearTimeout(state.timer);
        state.timer = null;
      }
      return;
    }

    for (const state of this.states.values()) {
      if (state.intersecting && state.ratio >= this.threshold) {
        this.arm(state);
      }
    }
  }
}
