// ─────────────────────────────────────────────────────────────────────────────
// VENDORED COPY — do not edit by hand.
// Source: flaxia-ads/packages/client-sdk/src/rank/rank.ts
// Synced for the privacy-first ads demo. Re-sync from the upstream package.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Int8 ranking used on device. Embeddings are quantized to signed bytes with a
 * per-vector scale; the L2 norm is carried alongside so cosine similarity can
 * be evaluated without ever dequantizing the full vector.
 */

export interface QuantizedEmbedding {
  data: Int8Array;
  scale: number;
  /** L2 norm of the dequantized vector (i.e. of data * scale). */
  norm: number;
}

export interface RankCandidate {
  id: string;
  embedding: QuantizedEmbedding;
}

export interface RankedCandidate extends RankCandidate {
  score: number;
}

/** Cosine similarity of two quantized embeddings. */
export function cosine(a: QuantizedEmbedding, b: QuantizedEmbedding): number {
  if (a.data.length !== b.data.length) {
    throw new RangeError(`Embedding dimensions differ: ${a.data.length} !== ${b.data.length}`);
  }

  let dot = 0;
  for (let i = 0; i < a.data.length; i++) {
    dot += a.data[i]! * b.data[i]!;
  }

  const denominator = a.norm * b.norm;
  if (denominator === 0) return 0;

  return (dot * a.scale * b.scale) / denominator;
}

/** Return the `k` candidates most similar to `interest`, best first. */
export function rankTopK(
  candidates: readonly RankCandidate[],
  interest: QuantizedEmbedding,
  k: number,
): RankedCandidate[] {
  const limit = Math.min(Math.floor(k), candidates.length);
  if (!Number.isFinite(limit) || limit <= 0) return [];

  return candidates
    .map((candidate) => ({
      ...candidate,
      score: cosine(candidate.embedding, interest),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/**
 * Epsilon-greedy selection over an already-ranked shortlist. With probability
 * `epsilon` a uniformly random item is explored, otherwise the top item is
 * exploited. `rng` must return values in [0, 1).
 */
export function pickWithExploration<T>(top: readonly T[], epsilon: number, rng: () => number): T {
  if (top.length === 0) {
    throw new RangeError('pickWithExploration requires at least one candidate');
  }

  const probability = Math.min(1, Math.max(0, epsilon));
  if (rng() < probability) {
    const index = Math.min(top.length - 1, Math.floor(rng() * top.length));
    return top[index]!;
  }

  return top[0]!;
}
