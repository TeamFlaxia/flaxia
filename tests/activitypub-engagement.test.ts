// Engagement ingestion for federated posts: bounded AP Note/collection reads,
// fail-closed metrics and score recomputation in the popularity pool.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { runPoolDiscovery } from '../functions/lib/activitypub/ap-pool.ts';
import {
  createEngagementReader,
  ENGAGEMENT_MAX_FETCHES_PER_RUN,
  type EngagementOptions,
} from '../functions/lib/activitypub/engagement.ts';
import { computePoolScore } from '../functions/lib/activitypub/pool-normalize.ts';
import { createTestDatabase, seedLocalUser, type TestDatabase } from './helpers/d1.ts';

const BASE = 'https://flaxia.app';
const DOMAIN = 'mastodon.test';
const ACTOR = `https://${DOMAIN}/users/alice`;
const NOTE = `${ACTOR}/statuses/1`;
const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';
const CREATED_AT = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const ENV = { BASE_URL: BASE, AP_POOL_SEED_DOMAINS: DOMAIN };

type Stub = { requests: string[]; restore: () => void };

function stubFetch(handler: (url: string) => unknown | null): Stub {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    const body = handler(url);
    if (body === null) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/activity+json' },
    });
  }) as typeof fetch;
  return { requests, restore: () => (globalThis.fetch = original) };
}

function noteDocument(likes: unknown, shares: unknown, replies: unknown): Record<string, unknown> {
  return { id: NOTE, type: 'Note', likes, shares, replies };
}

async function withPinnedClock<T>(now: number, fn: () => Promise<T>): Promise<T> {
  const original = Date.now;
  Date.now = () => now;
  try {
    return await fn();
  } finally {
    Date.now = original;
  }
}

function outboxFetch(note: Record<string, unknown>): (url: string) => unknown | null {
  return (url) => {
    if (url === ACTOR) return { id: ACTOR, type: 'Person', inbox: `${ACTOR}/inbox`, outbox: `${ACTOR}/outbox` };
    if (url === `${ACTOR}/outbox`) {
      return {
        type: 'OrderedCollection',
        orderedItems: [
          {
            type: 'Create',
            object: {
              id: NOTE,
              type: 'Note',
              content: '<p>Hello federation</p>',
              published: CREATED_AT,
              attributedTo: ACTOR,
              to: [PUBLIC],
            },
          },
        ],
      };
    }
    if (url === NOTE) return note;
    return null;
  };
}

async function seedPoolActor(db: TestDatabase): Promise<void> {
  await seedLocalUser(db, { id: 'local', username: 'local' });
  await db
    .prepare(
      `INSERT INTO ap_actors (actor_url, inbox_url, preferred_username, display_name, domain, fetched_at)
       VALUES (?, ?, 'alice', 'Alice', ?, ?)
       ON CONFLICT(actor_url) DO UPDATE SET fetched_at = excluded.fetched_at`,
    )
    .bind(ACTOR, `${ACTOR}/inbox`, DOMAIN, CREATED_AT)
    .run();
}

afterEach(() => {
  // Every test restores its own stub; a failure must not leak a global fetch.
});

describe('federated engagement reader', () => {
  it('reads inline totals, collection URLs and nested replies collections', async () => {
    const stub = stubFetch((url) => {
      if (url === NOTE) {
        return noteDocument({ type: 'Collection', totalItems: 42 }, `${ACTOR}/statuses/1/shares`, {
          type: 'Collection',
          collection: { type: 'Collection', totalItems: 7 },
        });
      }
      if (url === `${ACTOR}/statuses/1/shares`) return { type: 'Collection', totalItems: 9 };
      return null;
    });
    try {
      const reader = createEngagementReader(ENV);
      const counts = await reader.read(NOTE, DOMAIN);
      assert.deepEqual(counts, { favourites: 42, reblogs: 9, replies: 7 });
      assert.equal(stub.requests.filter((url) => url === `${ACTOR}/statuses/1/shares`).length, 1);
    } finally {
      stub.restore();
    }
  });

  it('counts inline item arrays and ignores invalid or negative counters', async () => {
    const stub = stubFetch((url) =>
      url === NOTE
        ? noteDocument({ orderedItems: ['a', 'b'] }, { totalItems: -5 }, { items: new Array(12).fill('x') })
        : null,
    );
    try {
      const counts = await createEngagementReader(ENV).read(NOTE, DOMAIN);
      assert.deepEqual(counts, { favourites: 2, reblogs: 0, replies: 12 });
    } finally {
      stub.restore();
    }
  });

  it('fails closed on a failed Note fetch and never follows a foreign collection URL', async () => {
    let stub = stubFetch(() => null);
    try {
      assert.equal(await createEngagementReader(ENV).read(NOTE, DOMAIN), null);
    } finally {
      stub.restore();
    }
    stub = stubFetch((url) => {
      if (url === NOTE) return noteDocument('https://evil.example/likes', 0, 0);
      return { totalItems: 999 };
    });
    try {
      const counts = await createEngagementReader(ENV).read(NOTE, DOMAIN);
      assert.deepEqual(counts, { favourites: 0, reblogs: 0, replies: 0 });
      assert.ok(!stub.requests.some((url) => url.includes('evil.example')));
    } finally {
      stub.restore();
    }
  });

  it('caps fetches, concurrency and the total run budget', async () => {
    let active = 0;
    let peak = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return new Response(JSON.stringify(noteDocument({ totalItems: 1 }, 0, 0)), {
        status: 200,
        headers: { 'Content-Type': 'application/activity+json' },
      });
    }) as typeof fetch;
    try {
      const capped: EngagementOptions = { maxFetches: 2, maxConcurrency: 2, budgetMs: 1000 };
      const reader = createEngagementReader(ENV, capped);
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => reader.read(`${ACTOR}/statuses/${i}`, DOMAIN)),
      );
      assert.equal(results.filter(Boolean).length, 2, 'only two documents may be fetched per run');
      assert.ok(peak <= 2, 'no more than two concurrent fetches');

      const expired = createEngagementReader(ENV, { budgetMs: 1 });
      await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(await expired.read(NOTE, DOMAIN), null);
    } finally {
      globalThis.fetch = original;
    }
    assert.ok(ENGAGEMENT_MAX_FETCHES_PER_RUN > 0);
  });
});

describe('pool engagement integration', () => {
  it('stores remote engagement counts and recomputes the ranking score', async () => {
    const db = createTestDatabase();
    await seedPoolActor(db);
    const note = noteDocument({ totalItems: 80 }, { totalItems: 12 }, { totalItems: 4 });
    const stub = stubFetch(outboxFetch(note));
    const now = Date.parse(CREATED_AT) + 60 * 60 * 1000;
    try {
      const result = await withPinnedClock(now, () => runPoolDiscovery({ ...ENV, DB: db as never }));
      assert.equal(result.inserted, 1);
      assert.equal(result.errors, 0);
      const metrics = await db
        .prepare('SELECT favourites, reblogs, score FROM ap_pool_metrics')
        .first<{ favourites: number; reblogs: number; score: number }>();
      assert.equal(metrics?.favourites, 80);
      assert.equal(metrics?.reblogs, 12);
      assert.ok(
        Math.abs((metrics?.score ?? 0) - computePoolScore({ favourites: 80, reblogs: 12, createdAt: CREATED_AT })) <
          0.0001,
      );
      assert.ok(stub.requests.filter((url) => url === NOTE).length <= 1);
      // Replies are read but deliberately not persisted: no schema change.
      const columns = await db.prepare('PRAGMA table_info(ap_pool_metrics)').all<{ name: string }>();
      assert.ok(!columns.results.some((column) => column.name === 'replies'));
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('promotes a liked/reposted post above a quieter one in the ranked feed', async () => {
    const db = createTestDatabase();
    await seedPoolActor(db);
    const quietId = `${ACTOR}/statuses/2`;
    const original = outboxFetch(noteDocument({ totalItems: 80 }, { totalItems: 12 }, 0));
    const stub = stubFetch((url) => {
      if (url === quietId) return noteDocument({ totalItems: 0 }, 0, 0);
      return original(url);
    });
    const now = Date.parse(CREATED_AT) + 60 * 60 * 1000;
    try {
      await withPinnedClock(now, () => runPoolDiscovery({ ...ENV, DB: db as never }));
      const scores = await db
        .prepare(
          `SELECT p.ap_object_id AS id, pm.score FROM posts p
           JOIN ap_pool_metrics pm ON pm.post_id = p.id ORDER BY pm.score DESC`,
        )
        .all<{ id: string; score: number }>();
      assert.ok((scores.results[0]?.score ?? 0) > (scores.results[1]?.score ?? 0));
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('keeps previously stored metrics when a later engagement fetch fails', async () => {
    const db = createTestDatabase();
    await seedPoolActor(db);
    const now = Date.parse(CREATED_AT) + 60 * 60 * 1000;
    const first = stubFetch(outboxFetch(noteDocument({ totalItems: 55 }, { totalItems: 6 }, 0)));
    try {
      await withPinnedClock(now, () => runPoolDiscovery({ ...ENV, DB: db as never }));
    } finally {
      first.restore();
    }
    const before = await db.prepare('SELECT favourites, reblogs, score FROM ap_pool_metrics').first<{
      favourites: number;
      reblogs: number;
      score: number;
    }>();
    const failing = stubFetch((url) => (url === NOTE ? null : outboxFetch(noteDocument(0, 0, 0))(url)));
    try {
      await withPinnedClock(now, () => runPoolDiscovery({ ...ENV, DB: db as never }));
      const after = await db.prepare('SELECT favourites, reblogs, score FROM ap_pool_metrics').first<{
        favourites: number;
        reblogs: number;
        score: number;
      }>();
      assert.deepEqual(after, before);
      assert.equal(failing.requests.filter((url) => url === NOTE).length, 1, 'a failure must not be retried');
    } finally {
      failing.restore();
      db.close();
    }
  });
});
