import type { Ad, Post, TimelineItem } from '../../shared/types/post.ts';
import {
  blendEmbeddings,
  createEmptyEmbedding,
  createToyEmbeddingEngine,
  type EmbeddingEngine,
} from './ads/toy-embedder.ts';
import { pickWithExploration, type QuantizedEmbedding, rankTopK } from './ads-sdk/index.ts';

/** Exploration rate for the epsilon-greedy pick over the ranked shortlist. */
export const ADS_EXPLORATION_RATE = 0.1;

/** Number of on-device ranked ads the picker chooses from. */
export const ADS_SHORTLIST_SIZE = 5;

export interface InjectAdsOptions {
  /** Insert one ad after every N posts (same spacing rule as before). */
  everyN: number;
  /** Embedder used for both interest and ad vectors. Defaults to the toy embedder. */
  engine?: EmbeddingEngine;
  /** Uniform random source in [0, 1); inject a seeded RNG for deterministic tests. */
  rng?: () => number;
  /** Explicit interest vector. When omitted it is built from `viewedPosts`. */
  profile?: QuantizedEmbedding | null;
  /** Posts the reader has seen in this feed; only their text is embedded. */
  viewedPosts?: readonly Post[];
  epsilon?: number;
  shortlistSize?: number;
}

/**
 * Build a local interest vector from the posts the reader has viewed in this
 * feed. Runs entirely on device and returns a quantized int8 embedding, the
 * same shape the friedflaxia WASM engine will emit.
 */
export function buildInterestProfile(
  posts: readonly Post[],
  engine: EmbeddingEngine = createToyEmbeddingEngine(),
): QuantizedEmbedding {
  let profile = createEmptyEmbedding(engine.dimensions);
  let counted = 0;

  for (const post of posts) {
    const text = post.text.trim();
    if (!text) continue;
    counted += 1;
    profile = blendEmbeddings(profile, engine.embed(text), 1 / counted);
  }

  return profile;
}

/**
 * Rank the active ad catalog against the interest vector and return the best
 * `limit` ads (best first). Only ad text is embedded; the ad payload, click URL
 * and tracking fields never influence ranking.
 */
export function rankAdCatalog(
  ads: readonly Ad[],
  interest: QuantizedEmbedding,
  engine: EmbeddingEngine = createToyEmbeddingEngine(),
  limit: number = ADS_SHORTLIST_SIZE,
): Ad[] {
  if (ads.length === 0) return [];

  const byId = new Map(ads.map((ad) => [ad.id, ad] as const));
  const candidates = ads.map((ad) => ({
    id: ad.id,
    embedding: engine.embed(ad.body_text || ad.id),
  }));

  return rankTopK(candidates, interest, limit)
    .map((candidate) => byId.get(candidate.id))
    .filter((ad): ad is Ad => ad !== undefined);
}

function resolveOptions(third: InjectAdsOptions | number): InjectAdsOptions {
  return typeof third === 'number' ? { everyN: third } : third;
}

/**
 * Insert sponsored items into a page of posts. The ad for the first slot is
 * picked from the top-5 on-device ranking with 10% epsilon-greedy exploration;
 * later slots continue through the same ranked shortlist. Pure: all
 * dependencies (RNG, embedder, profile) can be injected.
 */
export function injectAds(posts: Post[], ads: readonly Ad[], options: InjectAdsOptions | number): TimelineItem[] {
  const resolved = resolveOptions(options);
  const everyN = Math.max(1, Math.floor(resolved.everyN) || 1);

  if (ads.length === 0 || posts.length === 0) return posts;

  const engine = resolved.engine ?? createToyEmbeddingEngine();
  const rng = resolved.rng ?? Math.random;
  const interest =
    resolved.profile !== undefined && resolved.profile !== null
      ? resolved.profile
      : buildInterestProfile(resolved.viewedPosts ?? [], engine);
  const shortlist = rankAdCatalog(ads, interest, engine, resolved.shortlistSize ?? ADS_SHORTLIST_SIZE);

  if (shortlist.length === 0) return posts;

  const pick = pickWithExploration(shortlist, resolved.epsilon ?? ADS_EXPLORATION_RATE, rng);
  const start = Math.max(0, shortlist.indexOf(pick));
  const ordered = [...shortlist.slice(start), ...shortlist.slice(0, start)];

  const result: TimelineItem[] = [];
  let adIndex = 0;

  posts.forEach((post, i) => {
    result.push(post);
    if ((i + 1) % everyN === 0) {
      result.push(ordered[adIndex % ordered.length]!);
      adIndex += 1;
    }
  });

  return result;
}
