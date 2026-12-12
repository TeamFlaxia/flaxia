// ─────────────────────────────────────────────────────────────────────────────
// VENDORED COPY — do not edit by hand.
// Source: flaxia-ads/packages/client-sdk/src/index.ts
// Synced for the privacy-first ads demo. Re-sync from the upstream package.
// ─────────────────────────────────────────────────────────────────────────────

export type { ConsentListener, ConsentSnapshot, InterestLearningConsent } from './consent/consent.ts';
export { CONSENT_RECORD_KEY, ConsentStore } from './consent/consent.ts';
export type { FlaxiaDatabase, FlaxiaStoreName, StoredProfileRecord } from './db.ts';
export { createMemoryDatabase, DB_NAME, DB_VERSION, openFlaxiaDB } from './db.ts';
export type { EncryptedProfileBlob, LocalProfile } from './profile/store.ts';
export {
  DEVICE_KEY_RECORD_KEY,
  LEARNING_ENABLED_RECORD_KEY,
  LocalProfileStore,
  PROFILE_RECORD_KEY,
} from './profile/store.ts';
export type { QuantizedEmbedding, RankCandidate, RankedCandidate } from './rank/rank.ts';
export { cosine, pickWithExploration, rankTopK } from './rank/rank.ts';
export type {
  IntersectionEntryLike,
  IntersectionObserverInitLike,
  IntersectionObserverLike,
  ObserverFactory,
  ViewabilityOptions,
  ViewableImpression,
  VisibilityDocument,
} from './viewability/viewability.ts';
export { ViewabilityTracker } from './viewability/viewability.ts';
