// Toy on-device embedder for the privacy-first ads demo.
//
// STAND-IN, NOT THE PRODUCTION MODEL: the shipping app will call the
// friedflaxia WASM engine (EmbeddingGemma 2) through `EmbeddingEngine`. This
// hashed-bucket implementation exists only so the demo can rank a local ad
// catalog deterministically in the browser without shipping a model. It maps
// lowercase tokens into fixed-size buckets, normalizes, and quantizes to int8
// with a per-vector scale, matching the shape the real engine will return.
//
// The interface is deliberately pluggable: swap the engine, keep the callers.

import type { QuantizedEmbedding } from '../ads-sdk/index.ts';

export const TOY_EMBEDDING_DIMENSIONS = 64;
export const TOY_EMBEDDING_MODEL_ID = 'toy-hashed-int8-v1';

/** Contract the friedflaxia WASM engine will implement. */
export interface EmbeddingEngine {
  readonly modelId: string;
  readonly dimensions: number;
  embed(text: string): QuantizedEmbedding;
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1);
}

/** Quantize real-valued buckets into signed bytes with a shared scale. */
export function quantizeBuckets(values: readonly number[]): QuantizedEmbedding {
  const data = new Int8Array(values.length);
  let maxAbs = 0;
  for (const value of values) {
    const magnitude = Math.abs(value);
    if (magnitude > maxAbs) maxAbs = magnitude;
  }

  if (maxAbs === 0) {
    return { data, scale: 1, norm: 0 };
  }

  const scale = maxAbs / 127;
  let sumSquares = 0;
  for (let i = 0; i < values.length; i++) {
    const quantized = Math.max(-127, Math.min(127, Math.round(values[i]! / scale)));
    data[i] = quantized;
    const restored = quantized * scale;
    sumSquares += restored * restored;
  }

  return { data, scale, norm: Math.sqrt(sumSquares) };
}

/** A profile-shaped embedding with no learned signal. */
export function createEmptyEmbedding(dimensions = TOY_EMBEDDING_DIMENSIONS): QuantizedEmbedding {
  return { data: new Int8Array(dimensions), scale: 1, norm: 0 };
}

/**
 * Blend an update vector into a base vector without dequantizing anything the
 * caller sees. Used when a viewable impression or a click nudges the profile.
 */
export function blendEmbeddings(
  base: QuantizedEmbedding,
  update: QuantizedEmbedding,
  weight: number,
): QuantizedEmbedding {
  if (base.data.length !== update.data.length) {
    throw new RangeError(`Embedding dimensions differ: ${base.data.length} !== ${update.data.length}`);
  }

  const values = new Array<number>(base.data.length);
  for (let i = 0; i < base.data.length; i++) {
    values[i] = base.data[i]! * base.scale + update.data[i]! * update.scale * weight;
  }
  return quantizeBuckets(values);
}

export function createToyEmbeddingEngine(dimensions = TOY_EMBEDDING_DIMENSIONS): EmbeddingEngine {
  return {
    modelId: TOY_EMBEDDING_MODEL_ID,
    dimensions,
    embed(text: string): QuantizedEmbedding {
      const buckets = new Array<number>(dimensions).fill(0);
      for (const token of tokenize(text)) {
        const hash = fnv1a(token);
        const bucket = hash % dimensions;
        const sign = (hash & 0x0100_0000) === 0 ? 1 : -1;
        buckets[bucket] = (buckets[bucket] ?? 0) + sign;
      }
      return quantizeBuckets(buckets);
    },
  };
}
