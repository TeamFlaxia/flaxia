// ─────────────────────────────────────────────────────────────────────────────
// VENDORED COPY — do not edit by hand.
// Source: flaxia-ads/packages/client-sdk/src/consent/consent.ts
// Synced for the privacy-first ads demo. Re-sync from the upstream package.
// ─────────────────────────────────────────────────────────────────────────────

import { type FlaxiaDatabase, openFlaxiaDB } from '../db.ts';

export type InterestLearningConsent = 'granted' | 'denied' | 'unset';

export interface ConsentSnapshot {
  /** Contextual ads are always served; consent only gates interest learning. */
  readonly contextualAds: true;
  readonly interestLearning: InterestLearningConsent;
}

export type ConsentListener = (state: ConsentSnapshot) => void;

export const CONSENT_RECORD_KEY = 'consent';

const CONSENT_STATES: readonly InterestLearningConsent[] = ['granted', 'denied', 'unset'];

function isConsentState(value: unknown): value is InterestLearningConsent {
  return typeof value === 'string' && (CONSENT_STATES as readonly string[]).includes(value);
}

/**
 * Consent state persisted in the shared "meta" object store. Contextual ads
 * are unconditionally enabled; the stored value only controls whether the
 * interest profile may be learned/updated on device.
 */
export class ConsentStore {
  private readonly dbPromise: Promise<FlaxiaDatabase>;
  private readonly ready: Promise<void>;
  private readonly listeners = new Set<ConsentListener>();
  private snapshot: ConsentSnapshot = {
    contextualAds: true,
    interestLearning: 'unset',
  };

  constructor(dbPromise?: Promise<FlaxiaDatabase>) {
    this.dbPromise = dbPromise ?? openFlaxiaDB();
    this.ready = this.load();
  }

  private async load(): Promise<void> {
    const db = await this.dbPromise;
    const stored = await db.get('meta', CONSENT_RECORD_KEY);
    if (isConsentState(stored)) {
      this.snapshot = { ...this.snapshot, interestLearning: stored };
    }
  }

  async get(): Promise<ConsentSnapshot> {
    await this.ready;
    return { ...this.snapshot };
  }

  async getInterestLearning(): Promise<InterestLearningConsent> {
    await this.ready;
    return this.snapshot.interestLearning;
  }

  async setInterestLearning(state: InterestLearningConsent): Promise<void> {
    if (!isConsentState(state)) {
      throw new TypeError(`Invalid interest learning consent: ${String(state)}`);
    }

    await this.ready;
    const db = await this.dbPromise;
    await db.put('meta', state, CONSENT_RECORD_KEY);
    this.snapshot = { ...this.snapshot, interestLearning: state };
    this.notify();
  }

  /** Subscribe to consent changes. Returns an unsubscribe function. */
  subscribe(listener: ConsentListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      listener({ ...this.snapshot });
    }
  }

  async close(): Promise<void> {
    await this.ready;
    (await this.dbPromise).close();
  }
}
