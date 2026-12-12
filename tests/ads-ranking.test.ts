import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Ad, Post, TimelineItem } from '../shared/types/post.ts';
import { createToyEmbeddingEngine } from '../src/lib/ads/toy-embedder.ts';
import { type QuantizedEmbedding, rankTopK } from '../src/lib/ads-sdk/index.ts';
import { buildInterestProfile, injectAds, rankAdCatalog } from '../src/lib/inject-ads.ts';

const engine = createToyEmbeddingEngine();

function post(id: string, text: string): Post {
  return {
    id,
    user_id: `u-${id}`,
    username: `user-${id}`,
    text,
    hashtags: '',
    created_at: '2026-01-01T00:00:00.000Z',
    fresh_count: 0,
    bookmark_count: 0,
    reply_count: 0,
    impressions: 0,
    depth: 0,
  } as unknown as Post;
}

function ad(id: string, body: string): Ad {
  return {
    id,
    ad_type: 'self_hosted',
    body_text: body,
    payload_key: null,
    payload_type: null,
    click_url: null,
    impressions: 0,
    clicks: 0,
  };
}

function isAdItem(item: TimelineItem): item is Ad {
  return 'ad_type' in item;
}

function isPostItem(item: TimelineItem): item is Post {
  return 'user_id' in item;
}

/** Deterministic mulberry32 PRNG, values in [0, 1). */
function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const ADS: readonly Ad[] = [
  ad('coffee', 'Single-origin coffee beans roasted weekly for a quieter morning'),
  ad('hiking', 'Ultralight hiking shells and daypacks for ridge lines and forest loops'),
  ad('music', 'Independent vinyl records and new pressings for the long way home'),
  ad('gaming', 'Browser game toolkit with sprites, sound and score loops'),
  ad('books', 'Essays, novels and field guides chosen by booksellers'),
  ad('plants', 'Hardy houseplants and terracotta pots for the window sill'),
  ad('running', 'Everyday running trainers tuned for pavement and park paths'),
];

describe('ads/ranking', () => {
  it('orders candidates by cosine similarity to the interest vector', () => {
    const cos = engine.embed('coffee beans roast');
    const coffee = engine.embed('coffee beans roasted weekly');
    const hiking = engine.embed('hiking shells and daypacks');

    const ranked = rankTopK(
      [
        { id: 'hiking', embedding: hiking },
        { id: 'coffee', embedding: coffee },
      ],
      cos,
      2,
    );

    assert.equal(ranked[0]?.id, 'coffee');
    assert.ok((ranked[0]?.score ?? 0) > (ranked[1]?.score ?? 0));
  });

  it('builds a non-empty int8 profile from viewed posts', () => {
    const viewed = [post('p1', 'coffee coffee beans'), post('p2', 'coffee roast')];
    const profile = buildInterestProfile(viewed, engine);

    assert.equal(profile.data.length, engine.dimensions);
    assert.ok(profile.norm > 0);

    const ranked = rankAdCatalog(ADS, profile, engine, 5);
    assert.equal(ranked.length, 5);
    assert.equal(ranked[0]?.id, 'coffee');
  });

  it('inserts one ad after every N posts', () => {
    const posts = Array.from({ length: 10 }, (_, i) => post(`p${i}`, ''));
    const items = injectAds(posts, ADS, {
      everyN: 3,
      engine,
      profile: engine.embed('coffee'),
      rng: () => 0.5,
    });

    assert.equal(items.length, 13);
    assert.ok(isAdItem(items[3]!));
    assert.ok(isAdItem(items[7]!));
    assert.ok(isAdItem(items[11]!));
    assert.ok(isPostItem(items[0]!));
    assert.ok(isPostItem(items[1]!));
    assert.ok(isPostItem(items[2]!));
  });

  it('exploits the top-ranked ad when the random draw is above epsilon', () => {
    const profile = engine.embed('coffee beans roast');
    const ranked = rankAdCatalog(ADS, profile, engine, 5);
    const posts = [post('p1', ''), post('p2', ''), post('p3', ''), post('p4', '')];

    const items = injectAds(posts, ADS, {
      everyN: 4,
      engine,
      profile,
      epsilon: 0.1,
      rng: () => 0.5,
    });

    const firstAd = items.find(isAdItem);
    assert.ok(firstAd);
    assert.equal(firstAd.id, ranked[0]?.id);
  });

  it('explores a lower-ranked ad when the random draw is below epsilon', () => {
    const profile = engine.embed('coffee beans roast');
    const ranked = rankAdCatalog(ADS, profile, engine, 5);
    const draws = [0, 0.999];
    let draw = 0;

    const items = injectAds([post('p1', ''), post('p2', ''), post('p3', ''), post('p4', '')], ADS, {
      everyN: 4,
      engine,
      profile,
      epsilon: 0.1,
      rng: () => draws[draw++ % draws.length] ?? 0,
    });

    const firstAd = items.find(isAdItem);
    assert.ok(firstAd);
    assert.equal(firstAd.id, ranked[4]?.id);
  });

  it('is deterministic with a seeded RNG for the same inputs', () => {
    const viewed = [post('v1', 'coffee'), post('v2', 'coffee roast')];
    const posts = Array.from({ length: 9 }, (_, i) => post(`p${i}`, 'music and vinyl'));

    const run = (): string[] =>
      injectAds(posts, ADS, { everyN: 3, engine, viewedPosts: viewed, rng: seededRng(42) }).map((item) => item.id);

    assert.deepEqual(run(), run());
  });

  it('returns the posts untouched when there are no ads', () => {
    const posts = [post('p1', 'hi'), post('p2', 'there')];
    assert.deepEqual(injectAds(posts, [], { everyN: 2, engine }), posts);
  });

  it('caps the shortlist at five even with a larger catalog', () => {
    const interest: QuantizedEmbedding = engine.embed('coffee');
    assert.equal(rankAdCatalog(ADS, interest, engine, 5).length, 5);
  });
});
