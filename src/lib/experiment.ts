// Real-user A/B experiment assignment. Variant is stable per anonymous id
// (FNV-1a hash, 50/50) and persists in localStorage; SSR or storage failure
// falls back to 'control'.

export type ExperimentVariant = 'control' | 'variant';

export interface ExperimentRanking {
  personalWeight: number;
  mmrLambda: number;
  maxPerAuthor: number;
}

const EXPERIMENT_KEY = 'flaxia:experiment:v1';
const ANON_KEY = 'flaxia:experiment-anon:v1';

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const CONTROL_RANKING: ExperimentRanking = { personalWeight: 0.45, mmrLambda: 0.75, maxPerAuthor: 2 };
const VARIANT_RANKING: ExperimentRanking = { personalWeight: 0.62, mmrLambda: 0.86, maxPerAuthor: 3 };

/** FNV-1a 32-bit stable hash; 50/50 split on parity. */
export function variantForId(id: string): ExperimentVariant {
  let hash = FNV_OFFSET_BASIS;
  for (const byte of new TextEncoder().encode(id)) {
    hash ^= byte;
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash % 2 === 0 ? 'control' : 'variant';
}

function isExperimentVariant(value: string | null): value is ExperimentVariant {
  return value === 'control' || value === 'variant';
}

function randomUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getExperimentVariant(): ExperimentVariant {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'control';
    const stored = window.localStorage.getItem(EXPERIMENT_KEY);
    if (isExperimentVariant(stored)) return stored;

    let anonId = window.localStorage.getItem(ANON_KEY);
    if (!anonId) {
      anonId = randomUUID();
      window.localStorage.setItem(ANON_KEY, anonId);
    }
    const variant = variantForId(anonId);
    window.localStorage.setItem(EXPERIMENT_KEY, variant);
    return variant;
  } catch {
    return 'control';
  }
}

export function getExperimentRanking(): ExperimentRanking {
  return getExperimentVariant() === 'variant' ? { ...VARIANT_RANKING } : { ...CONTROL_RANKING };
}
