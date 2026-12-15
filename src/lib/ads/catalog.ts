// Mock text-ad catalog for the privacy-first ads demo. Every ad carries a
// pre-quantized int8 embedding produced by the local toy embedder, so ranking
// never leaves the browser and never needs a network round trip.

import type { QuantizedEmbedding } from '../ads-sdk/index.ts';
import { createToyEmbeddingEngine, type EmbeddingEngine } from './toy-embedder.js';

export interface TextAd {
  readonly id: string;
  readonly sponsor: string;
  readonly headline: string;
  readonly body: string;
  readonly topics: readonly string[];
  readonly embedding: QuantizedEmbedding;
}

interface AdSeed {
  id: string;
  sponsor: string;
  headline: string;
  body: string;
  topics: readonly string[];
}

const AD_SEEDS: readonly AdSeed[] = [
  {
    id: 'brew-house',
    sponsor: 'Brew House Coffee',
    headline: 'A quieter morning, one cup at a time',
    body: 'Small-batch beans roasted weekly. Filter, espresso, or cold brew — shipped from a local roastery.',
    topics: ['coffee', 'drinks', 'food'],
  },
  {
    id: 'trailhead-supply',
    sponsor: 'Trailhead Supply',
    headline: 'Weekend trails, lighter pack',
    body: 'Ultralight shells and daypacks built for ridge lines, forest loops and the walk home.',
    topics: ['outdoors', 'hiking', 'travel'],
  },
  {
    id: 'waveform-vinyl',
    sponsor: 'Waveform Vinyl',
    headline: 'Records for the long way home',
    body: 'New pressings from independent labels, curated by genre. Free local pickup on weekends.',
    topics: ['music', 'records', 'culture'],
  },
  {
    id: 'pixelforge',
    sponsor: 'PixelForge',
    headline: 'Build the small game you keep sketching',
    body: 'A browser toolkit for sprites, sound and score loops. Start with a template, ship a demo.',
    topics: ['gaming', 'design', 'technology'],
  },
  {
    id: 'kindling-books',
    sponsor: 'Kindling Books',
    headline: 'A stack for the slow evening',
    body: 'Essays, novels and field guides chosen by booksellers who read everything they shelve.',
    topics: ['books', 'reading', 'culture'],
  },
  {
    id: 'terra-studio',
    sponsor: 'Terra Studio',
    headline: 'Camera straps that disappear',
    body: 'Waxed canvas and brass hardware for photographers who walk more than they pose.',
    topics: ['photography', 'design', 'outdoors'],
  },
  {
    id: 'greenhouse-co',
    sponsor: 'Greenhouse Co.',
    headline: 'A window sill can be a garden',
    body: 'Hardy houseplants, terracotta pots and a simple watering schedule card in every box.',
    topics: ['plants', 'home', 'design'],
  },
  {
    id: 'stride-lab',
    sponsor: 'Stride Lab',
    headline: 'Run easy, recover easier',
    body: 'Everyday trainers and recovery sandals tuned for pavement, park paths and rainy mornings.',
    topics: ['fitness', 'running', 'health'],
  },
  {
    id: 'northwind-travel',
    sponsor: 'Northwind Travel',
    headline: 'Take the train one town further',
    body: 'Weekend itineraries with carry-on packing lists and quiet places to stay near the station.',
    topics: ['travel', 'outdoors', 'culture'],
  },
  {
    id: 'loam-home',
    sponsor: 'Loam Home',
    headline: 'Furniture that ages with the room',
    body: 'Solid-wood shelves and low tables finished with plant-based oil. Repair parts kept in stock.',
    topics: ['home', 'design', 'furniture'],
  },
  {
    id: 'loom-thread',
    sponsor: 'Loom & Thread',
    headline: 'Layers for unpredictable weather',
    body: 'Merino basics and workwear jackets made to be mended, not replaced every season.',
    topics: ['fashion', 'clothing', 'design'],
  },
  {
    id: 'simmer-club',
    sponsor: 'Simmer Club',
    headline: 'Dinner from what is already in the kitchen',
    body: 'A weekly box of pantry staples and three recipes that use the same eight ingredients.',
    topics: ['food', 'cooking', 'home'],
  },
];

const ENGINE: EmbeddingEngine = createToyEmbeddingEngine();

function toTextAd(seed: AdSeed): TextAd {
  const corpus = `${seed.headline} ${seed.body} ${seed.topics.join(' ')}`;
  return { ...seed, embedding: ENGINE.embed(corpus) };
}

export const AD_CATALOG: readonly TextAd[] = AD_SEEDS.map(toTextAd);

export const AD_BY_ID: ReadonlyMap<string, TextAd> = new Map(AD_CATALOG.map((ad) => [ad.id, ad] as const));

/** Always-safe ad for the first SSR paint. */
export const AD_FALLBACK: TextAd = AD_CATALOG[0]!;
