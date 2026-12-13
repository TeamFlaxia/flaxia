// Browser-only orchestration for the privacy-first ads demo: consent, the
// encrypted local interest profile, int8 ranking and epsilon-greedy selection.
// Nothing in this module performs a network request or touches cookies.

import {
  ConsentStore,
  createMemoryDatabase,
  type FlaxiaDatabase,
  type InterestLearningConsent,
  type LocalProfile,
  LocalProfileStore,
  openFlaxiaDB,
  pickWithExploration,
  type QuantizedEmbedding,
  type RankCandidate,
  rankTopK,
} from '../ads-sdk/index.ts';
import { AD_BY_ID, AD_CATALOG, AD_FALLBACK, type TextAd } from './catalog.js';
import {
  blendEmbeddings,
  createEmptyEmbedding,
  createToyEmbeddingEngine,
  type EmbeddingEngine,
  TOY_EMBEDDING_DIMENSIONS,
  TOY_EMBEDDING_MODEL_ID,
} from './toy-embedder.js';

const EXPLORATION_RATE = 0.1;
const ENGINE: EmbeddingEngine = createToyEmbeddingEngine();
const VIEW_LEARNING_WEIGHT = 0.08;
const CLICK_LEARNING_WEIGHT = 0.25;
const SHORTLIST_SIZE = 5;

const RANK_CANDIDATES: readonly RankCandidate[] = AD_CATALOG.map((ad) => ({
  id: ad.id,
  embedding: ad.embedding,
}));

export interface AdsSessionSnapshot {
  readonly interestLearning: InterestLearningConsent;
  readonly learningEnabled: boolean;
  readonly profile: LocalProfile | null;
  readonly impressions: number;
}

function profileToEmbedding(profile: LocalProfile): QuantizedEmbedding {
  let sumSquares = 0;
  for (const value of profile.data) {
    const restored = value * profile.scale;
    sumSquares += restored * restored;
  }
  return { data: profile.data, scale: profile.scale, norm: Math.sqrt(sumSquares) };
}

function adById(id: string): TextAd {
  return AD_BY_ID.get(id) ?? AD_FALLBACK;
}

/**
 * One browser session for the demo. Call `init()` once on mount, then feed it
 * viewability and click events. All persistence is IndexedDB (or the in-memory
 * shim fallback); the profile is encrypted by the vendored SDK.
 */
export class AdsSession {
  private db: FlaxiaDatabase | null = null;
  private profileStore: LocalProfileStore | null = null;
  private consentStore: ConsentStore | null = null;
  private interestLearning: InterestLearningConsent = 'unset';
  private learningEnabled = false;
  private impressions = 0;

  async init(): Promise<AdsSessionSnapshot> {
    let db: FlaxiaDatabase;
    try {
      db = (await openFlaxiaDB()) ?? createMemoryDatabase();
    } catch {
      db = createMemoryDatabase();
    }
    this.db = db;

    const dbPromise = Promise.resolve(db);
    this.profileStore = new LocalProfileStore(dbPromise);
    this.consentStore = new ConsentStore(dbPromise);

    this.interestLearning = await this.consentStore.getInterestLearning();
    const storedLearning = await this.profileStore.isLearningEnabled();
    this.learningEnabled = this.interestLearning === 'granted' && storedLearning;

    return this.snapshot(await this.loadProfile());
  }

  /** Rank the catalog, take the top five, then epsilon-greedy pick one. */
  selectAd(profile: LocalProfile | null): TextAd {
    const interest = profile ? profileToEmbedding(profile) : createEmptyEmbedding(TOY_EMBEDDING_DIMENSIONS);
    const shortlist = rankTopK(RANK_CANDIDATES, interest, SHORTLIST_SIZE);
    if (shortlist.length === 0) return AD_FALLBACK;

    const picked = pickWithExploration(shortlist, EXPLORATION_RATE, Math.random);
    return adById(picked.id);
  }

  /** A viewable impression is contextual, so it counts even with learning off. */
  async recordView(ad: TextAd): Promise<AdsSessionSnapshot> {
    this.impressions += 1;
    const profile = await this.learn(ad.embedding, VIEW_LEARNING_WEIGHT);
    return this.snapshot(profile);
  }

  /** A click is a stronger interest signal; it never counts as an impression. */
  async recordClick(ad: TextAd): Promise<AdsSessionSnapshot> {
    const profile = await this.learn(ad.embedding, CLICK_LEARNING_WEIGHT);
    return this.snapshot(profile);
  }

  /**
   * Learn from any viewed ad text (used by the timeline, where ads come from
   * the `ads.flaxia.app` catalog rather than the local text catalog).
   */
  async recordViewText(text: string, weight: number = VIEW_LEARNING_WEIGHT): Promise<AdsSessionSnapshot> {
    this.impressions += 1;
    const profile = await this.learn(ENGINE.embed(text), weight);
    return this.snapshot(profile);
  }

  /** Current interest-learning consent (contextual ads are always on). */
  async getConsent(): Promise<InterestLearningConsent> {
    return this.interestLearning;
  }

  /** Persist an explicit consent decision through the SDK consent store. */
  async setConsent(state: InterestLearningConsent): Promise<AdsSessionSnapshot> {
    if (state === 'unset') {
      await this.consentStore?.setInterestLearning('unset');
      await this.profileStore?.setLearningEnabled(false);
      this.interestLearning = 'unset';
      this.learningEnabled = false;
      return this.snapshot(await this.loadProfile());
    }

    return this.setLearning(state === 'granted');
  }

  async setLearning(enabled: boolean): Promise<AdsSessionSnapshot> {
    await this.consentStore?.setInterestLearning(enabled ? 'granted' : 'denied');
    await this.profileStore?.setLearningEnabled(enabled);
    this.interestLearning = enabled ? 'granted' : 'denied';
    this.learningEnabled = enabled;
    return this.snapshot(await this.loadProfile());
  }

  /** Human-readable summary derived only from the local profile. */
  summarize(profile: LocalProfile | null): string {
    if (!profile) {
      return 'No interests learned yet. Your profile stays empty on this device until you allow learning and view an ad.';
    }

    const shortlist = rankTopK(RANK_CANDIDATES, profileToEmbedding(profile), 3).filter(
      (candidate) => candidate.score > 0.01,
    );
    if (shortlist.length === 0) {
      return 'No interests learned yet. Your profile stays empty on this device until you allow learning and view an ad.';
    }

    const topics: string[] = [];
    for (const candidate of shortlist) {
      const ad = adById(candidate.id);
      for (const topic of ad.topics) {
        if (!topics.includes(topic) && topics.length < 4) {
          topics.push(topic);
        }
      }
    }
    return `On-device profile leans toward ${topics.join(', ')}.`;
  }

  /** Remove the encrypted profile, device key, consent and any metadata. */
  async deleteAll(): Promise<AdsSessionSnapshot> {
    await this.profileStore?.clearAll();
    this.interestLearning = 'unset';
    this.learningEnabled = false;
    this.impressions = 0;
    return this.snapshot(null);
  }

  private async loadProfile(): Promise<LocalProfile | null> {
    try {
      return (await this.profileStore?.load()) ?? null;
    } catch {
      return null;
    }
  }

  private async learn(embedding: QuantizedEmbedding, weight: number): Promise<LocalProfile | null> {
    if (!this.learningEnabled || !this.profileStore) {
      return this.loadProfile();
    }

    const current = await this.loadProfile();
    const base = current ? profileToEmbedding(current) : createEmptyEmbedding(TOY_EMBEDDING_DIMENSIONS);
    const next = blendEmbeddings(base, embedding, weight);
    const profile: LocalProfile = {
      version: 1,
      modelId: TOY_EMBEDDING_MODEL_ID,
      data: next.data,
      scale: next.scale,
    };

    try {
      await this.profileStore.save(profile);
      return profile;
    } catch {
      return current;
    }
  }

  private snapshot(profile: LocalProfile | null): AdsSessionSnapshot {
    return {
      interestLearning: this.interestLearning,
      learningEnabled: this.learningEnabled,
      profile,
      impressions: this.impressions,
    };
  }
}
