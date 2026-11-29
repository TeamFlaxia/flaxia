import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computePoolScore,
  domainBudgets,
  normalizeApNote,
  normalizeMastodonStatus,
  POOL_JOIN_SQL,
  POOL_SCORE_SQL,
  type PoolActorInfo,
  type PoolEnv,
  preferredPoolLanguage,
  prunePool,
  runPoolDiscovery,
  SEED_DOMAINS,
} from '../functions/lib/activitypub/ap-pool.ts';
import { handleIncomingActivity } from '../functions/lib/activitypub/handlers.ts';
import { discoverInstances, type SeedActor, selectActorsForDomain } from '../functions/lib/activitypub/pool-actors.ts';
import { detectedLanguage } from '../functions/lib/activitypub/pool-normalize.ts';
import { freshnessBoost } from '../functions/lib/scoring.ts';
import { createTestDatabase, seedLocalUser, type TestDatabase } from './helpers/d1.ts';

const BASE = 'https://flaxia.app';
const DOMAIN = 'mastodon.test';
const ACTOR_URL = `https://${DOMAIN}/users/alice`;
const OBJECT_ID = `${ACTOR_URL}/statuses/1`;
const CREATED_AT = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';

function envFor(db: TestDatabase, overrides: Partial<PoolEnv> = {}): PoolEnv {
  return {
    DB: db as unknown as PoolEnv['DB'],
    BASE_URL: BASE,
    AP_POOL_SEED_DOMAINS: DOMAIN,
    ...overrides,
  };
}

function withNow<T>(now: number, fn: () => T): T {
  const original = Date.now;
  Date.now = () => now;
  try {
    return fn();
  } finally {
    Date.now = original;
  }
}

async function withNowAsync<T>(now: number, fn: () => Promise<T>): Promise<T> {
  const original = Date.now;
  Date.now = () => now;
  try {
    return await fn();
  } finally {
    Date.now = original;
  }
}

function withFixedNow<T>(fn: () => T): T {
  return withNow(Date.parse(CREATED_AT) + 60 * 60 * 1000, fn);
}

function actorInfo(overrides: Partial<PoolActorInfo> = {}): PoolActorInfo {
  return {
    actorUrl: ACTOR_URL,
    domain: DOMAIN,
    username: `alice@${DOMAIN}`,
    displayName: 'Alice',
    iconUrl: `https://${DOMAIN}/avatar.png`,
    ...overrides,
  };
}

/** A normal AP Note shaped like the normalized feed of an outbox. */
function note(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: OBJECT_ID,
    url: `https://${DOMAIN}/@alice/1`,
    type: 'Note',
    content: '<p>Hello <b>world</b> &amp; friends</p><script>alert(1)</script>',
    published: CREATED_AT,
    attributedTo: ACTOR_URL,
    to: [PUBLIC],
    account: { url: ACTOR_URL, acct: 'alice' },
    ...overrides,
  };
}

/** Status-shaped input accepted by normalizeApNote (also used by old callers). */
function status(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: OBJECT_ID,
    url: `https://${DOMAIN}/@alice/1`,
    content: '<p>Hello <b>world</b> &amp; friends</p><script>alert(1)</script>',
    created_at: CREATED_AT,
    visibility: 'public',
    account: { url: ACTOR_URL, acct: 'alice', display_name: 'Alice', avatar: `https://${DOMAIN}/avatar.png` },
    favourites_count: 3,
    reblogs_count: 2,
    ...overrides,
  };
}

async function seedActor(
  db: TestDatabase,
  actorUrl: string,
  domain: string,
  fetchedAt = CREATED_AT,
  rank?: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ap_actors (actor_url, inbox_url, preferred_username, display_name, domain, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(actor_url) DO UPDATE SET domain = excluded.domain, fetched_at = excluded.fetched_at`,
    )
    .bind(actorUrl, `${actorUrl}/inbox`, actorUrl.split('/').pop(), 'Actor', domain, fetchedAt)
    .run();
  if (rank !== undefined) {
    await db
      .prepare(
        `INSERT INTO ap_actor_rank (actor_id, domain, rank, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(actor_id) DO UPDATE SET rank = excluded.rank`,
      )
      .bind(actorUrl, domain, rank, CREATED_AT)
      .run();
  }
}

type StubResult = { status?: number; body?: unknown };
type FetchStub = { restore: () => void; requests: string[] };

/** Stub every remote fetch; any REST/NodeInfo request is a hard failure. */
function stubFetch(handler: (url: string) => StubResult | null): FetchStub {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    if (/\/api\/v1\/|\/api\/tags\/|\/api\/notes\/|\/nodeinfo|\.well-known\/nodeinfo/.test(url)) {
      throw new Error(`vendor REST/NodeInfo endpoint contacted: ${url}`);
    }
    const result = handler(url);
    if (!result) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(result.body ?? null), {
      status: result.status ?? 200,
      headers: { 'Content-Type': 'application/activity+json' },
    });
  }) as typeof fetch;
  return {
    requests,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

/** Standard AP actor/outbox stub for one actor and a list of outbox entries. */
function apFetch(
  actor: string,
  entries: unknown[],
  options: { first?: string; pages?: Map<string, unknown[]>; nextPages?: Map<string, string> } = {},
): (url: string) => StubResult | null {
  return (url) => {
    if (url === actor)
      return { body: { id: actor, type: 'Person', inbox: `${actor}/inbox`, outbox: `${actor}/outbox` } };
    if (url === `${actor}/outbox`) {
      if (options.first) return { body: { type: 'OrderedCollection', first: options.first } };
      return { body: { type: 'OrderedCollection', totalItems: entries.length, orderedItems: entries } };
    }
    if (options.pages?.has(url)) {
      return {
        body: {
          type: 'OrderedCollectionPage',
          orderedItems: options.pages.get(url),
          next: options.nextPages?.get(url),
        },
      };
    }
    return null;
  };
}

const create = (object: Record<string, unknown>): Record<string, unknown> => ({ type: 'Create', object });

/** Serve status-shaped fixtures (including media_attachments) through an AP outbox. */
function statusOutboxFetch(statuses: Record<string, unknown>[]): (url: string) => StubResult | null {
  const entries = statuses.map((value) =>
    create({
      id: value.id,
      type: 'Note',
      url: value.url,
      attributedTo: ACTOR_URL,
      to: [PUBLIC],
      content: value.content,
      published: value.created_at,
      sensitive: value.sensitive,
      attachment: value.attachment ?? value.media_attachments,
    }),
  );
  return apFetch(ACTOR_URL, entries);
}

/** A D1-like DB that fails a batch containing the metrics insert. */
type TaggedStatement = ReturnType<TestDatabase['prepare']> & { readonly sql: string };
function failMetricsBatch(db: TestDatabase): PoolEnv['DB'] {
  const prepare = (sql: string, values: unknown[] = []): TaggedStatement => {
    const statement = values.length ? db.prepare(sql).bind(...values) : db.prepare(sql);
    return {
      bind: (...next: unknown[]) => prepare(sql, [...values, ...next]),
      first: <T>() => statement.first<T>(),
      all: <T>() => statement.all<T>(),
      run: () => statement.run(),
      sql,
    };
  };
  return {
    prepare,
    batch: async (statements: ReturnType<TestDatabase['prepare']>[]) => {
      if (statements.some((statement) => (statement as TaggedStatement).sql?.includes('INSERT INTO ap_pool_metrics'))) {
        throw new Error('injected ap_pool_metrics insert failure');
      }
      return db.batch(statements);
    },
  } as unknown as PoolEnv['DB'];
}

/** Pin crypto.randomUUID so ignored-insert tests have a deterministic id. */
async function withRandomUuid<T>(uuid: string, fn: () => Promise<T>): Promise<T> {
  const original = crypto.randomUUID;
  crypto.randomUUID = () => uuid;
  try {
    return await fn();
  } finally {
    crypto.randomUUID = original;
  }
}

describe('generic ActivityPub popularity pool', () => {
  it('scores observed counters and freshness, never Flaxia-only reactions', () =>
    withFixedNow(() => {
      const expected = 1.0 * Math.log1p(4) + 2.0 * Math.log1p(9) + 1.5 * freshnessBoost(CREATED_AT);
      assert.equal(
        computePoolScore({ favourites: 4, reblogs: 9, createdAt: CREATED_AT, flaxiaFresh: 2 } as never),
        expected,
      );
      assert.equal(
        computePoolScore({ favourites: 0, reblogs: 0, createdAt: CREATED_AT }),
        1.5 * freshnessBoost(CREATED_AT),
      );
      assert.ok(Number.isFinite(computePoolScore({ favourites: Number.NaN, reblogs: 9, createdAt: CREATED_AT })));
    }));

  it('normalizes an AP Note into a plain-text post with metrics and language', () =>
    withFixedNow(() => {
      const result = normalizeApNote(note(), actorInfo(), BASE);
      assert.ok(result);
      assert.equal(result.post.user_id, '');
      assert.equal(result.post.username, `alice@${DOMAIN}`);
      assert.equal(result.post.text, 'Hello world & friends');
      assert.equal(result.post.visibility, 'public');
      assert.equal(result.post.hidden, 0);
      assert.equal(result.post.ap_object_id, OBJECT_ID);
      assert.equal(result.post.actor_id, ACTOR_URL);
      assert.equal(result.metrics.favourites, 0, 'AP Notes expose no like count');
      assert.equal(result.metrics.reblogs, 0);
      assert.doesNotMatch(String(result.post.text), /<|script|&amp/);
    }));

  it('uses contentMap language and detects Japanese script when no metadata exists', () => {
    const ja = normalizeApNote(
      note({ contentMap: { ja: '<p>こんにちは</p>', en: '<p>hello</p>' }, content: '<p>hello</p>' }),
      actorInfo(),
      BASE,
    );
    assert.equal(ja?.post.text, 'こんにちは');
    assert.equal(ja?.metrics.language, 'ja');
    const en = normalizeApNote(
      note({ contentMap: { ja: '<p>こんにちは</p>', en: '<p>hello</p>' } }),
      actorInfo(),
      BASE,
      'en',
    );
    assert.equal(en?.post.text, 'hello');
    assert.equal(en?.metrics.language, 'en');
    const detected = normalizeApNote(note({ content: '<p>日本のゲーム</p>' }), actorInfo(), BASE);
    assert.equal(detected?.metrics.language, 'ja');
    const plain = normalizeApNote(note({ content: '<p>plain english</p>' }), actorInfo(), BASE);
    assert.equal(plain?.metrics.language, null);
    assert.equal(detectedLanguage('not a language'), null);
  });

  it('stores only the 200-character preview of remote text and marks sensitive posts hidden', () => {
    const body = 'あ'.repeat(300);
    const long = normalizeMastodonStatus(
      status({ content: `<p>${body}</p><script>alert(1)</script>` }),
      actorInfo(),
      BASE,
    );
    assert.ok(long);
    assert.equal(long.post.text, body.slice(0, 200), 'only the 200-char preview may be persisted');
    assert.doesNotMatch(String(long.post.text), /<script|alert\(1\)/, 'remote HTML must stay sanitized');
    const sensitive = normalizeMastodonStatus(status({ sensitive: true }), actorInfo(), BASE);
    assert.equal(sensitive?.post.hidden, 1);
  });

  it('bounds oversized remote payloads to the stored 200-character preview', () => {
    const tooLong = normalizeMastodonStatus(status({ content: `<p>${'x'.repeat(10_050)}</p>` }), actorInfo(), BASE);
    assert.ok(tooLong);
    assert.equal(String(tooLong.post.text).length, 200);
  });

  it('rejects boosts, private/direct statuses and unattributed or foreign statuses', () => {
    assert.equal(normalizeMastodonStatus(status({ reblog: { id: 'x' } }), actorInfo(), BASE), null);
    assert.equal(normalizeMastodonStatus(status({ visibility: 'private' }), actorInfo(), BASE), null);
    assert.equal(normalizeMastodonStatus(status({ visibility: 'direct' }), actorInfo(), BASE), null);
    assert.equal(normalizeMastodonStatus(status({ visibility: 'unlisted' }), actorInfo(), BASE), null);

    const otherAuthor = status({ account: { url: `https://${DOMAIN}/users/bob`, acct: 'bob' } });
    assert.equal(normalizeMastodonStatus(otherAuthor, actorInfo(), BASE), null);
    assert.equal(
      normalizeMastodonStatus(status({ attributedTo: `https://${DOMAIN}/users/bob` }), actorInfo(), BASE),
      null,
    );
    // Mastodon ids are often numeric; the absolute `url` is then the object id.
    assert.ok(normalizeMastodonStatus(status({ id: '12345' }), actorInfo(), BASE));
    assert.equal(normalizeMastodonStatus(status({ id: 'relative-id', url: 'not-a-url' }), actorInfo(), BASE), null);
    assert.equal(normalizeMastodonStatus(status({ id: 'https://evil.example/post/1' }), actorInfo(), BASE), null);
    // A status hosted on our own origin must never be re-imported as remote.
    const local = normalizeMastodonStatus(
      status({ id: `${BASE}/notes/1`, account: { url: BASE, acct: 'alice' } }),
      actorInfo({ actorUrl: BASE, domain: 'flaxia.app' }),
      BASE,
    );
    assert.equal(local, null);
  });

  it('keeps only the preview, marks sensitive Notes hidden and rejects non-public or foreign Notes', () => {
    const long = normalizeApNote(note({ content: `<p>${'あ'.repeat(300)}</p>` }), actorInfo(), BASE);
    assert.equal(String(long?.post.text).length, 200);
    assert.equal(normalizeApNote(note({ sensitive: true }), actorInfo(), BASE)?.post.hidden, 1);
    assert.equal(normalizeApNote(note({ type: 'Announce' }), actorInfo(), BASE), null);
    assert.equal(normalizeApNote(note({ to: [`${ACTOR_URL}/followers`] }), actorInfo(), BASE), null);
    assert.equal(normalizeApNote(note({ to: [], cc: [PUBLIC] }), actorInfo(), BASE), null);
    assert.equal(normalizeApNote(note({ attributedTo: `https://${DOMAIN}/users/bob` }), actorInfo(), BASE), null);
    assert.equal(normalizeApNote(note({ id: 'https://evil.example/post/1' }), actorInfo(), BASE), null);
    assert.equal(
      normalizeApNote(
        note({ id: `${BASE}/notes/1`, attributedTo: BASE }),
        actorInfo({ actorUrl: BASE, domain: 'flaxia.app' }),
        BASE,
      ),
      null,
    );
    assert.equal(normalizeMastodonStatus(status(), actorInfo(), BASE)?.metrics.favourites, 3);
    assert.ok(normalizeMastodonStatus(status({ id: '12345' }), actorInfo(), BASE));
  });

  it('rejects far-future timestamps and tolerates small clock drift', () => {
    const now = Date.parse(CREATED_AT) + 60 * 60 * 1000;
    assert.equal(
      withNow(now, () =>
        normalizeApNote(note({ published: new Date(now + 60 * 60 * 1000).toISOString() }), actorInfo(), BASE),
      ),
      null,
    );
    assert.ok(
      withNow(now, () =>
        normalizeApNote(note({ published: new Date(now + 2 * 60 * 1000).toISOString() }), actorInfo(), BASE),
      ),
    );
    assert.equal(normalizeApNote(note({ published: 'not-a-date' }), actorInfo(), BASE), null);
  });

  it('runs the exported join and score SQL against the real schema', async () => {
    const db = createTestDatabase();
    try {
      await db
        .prepare(`INSERT INTO posts (id, user_id, username, text, status, ap_object_id, created_at)
          VALUES ('pooled', '', 'alice@mastodon.test', 'remote', 'published', ?, ?)`)
        .bind(OBJECT_ID, CREATED_AT)
        .run();
      await db
        .prepare('INSERT INTO posts (id, user_id, username, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind('local', 'u1', 'alice', 'local', 'published', CREATED_AT)
        .run();
      await db
        .prepare(`INSERT INTO ap_pool_metrics (post_id, instance, favourites, reblogs, score, fetched_at)
          VALUES ('pooled', ?, 3, 2, 4.25, ?)`)
        .bind(DOMAIN, CREATED_AT)
        .run();
      const rows = await db
        .prepare(`SELECT p.id, ${POOL_SCORE_SQL} AS score FROM posts p ${POOL_JOIN_SQL} ORDER BY p.id`)
        .all<{ id: string; score: number }>();
      const byId = new Map(rows.results.map((row) => [row.id, row.score]));
      assert.equal(byId.get('pooled'), 4.25);
      assert.equal(byId.get('local'), 0);
    } finally {
      db.close();
    }
  });

  it('discovers a Mastodon actor outbox without touching any REST or NodeInfo endpoint', async () => {
    const db = createTestDatabase();
    await seedActor(db, ACTOR_URL, DOMAIN);
    const entries = [
      create(note()),
      create(note({ id: `${ACTOR_URL}/statuses/2`, reblog: { id: 'boost' } })),
      create(note({ id: `${ACTOR_URL}/statuses/3`, to: [`${ACTOR_URL}/followers`] })),
    ];
    const stub = stubFetch(apFetch(ACTOR_URL, entries));
    try {
      const result = await runPoolDiscovery(envFor(db));
      assert.deepEqual(result, {
        instances: 1,
        fetched: 1,
        stored: 1,
        inserted: 1,
        refreshed: 0,
        skipped: 2,
        errors: 0,
      });
      assert.ok(
        stub.requests.every((url) => url.includes('/outbox') || url === ACTOR_URL || url === OBJECT_ID),
        'only the actor, its outbox and the Note itself may be fetched',
      );
      const metrics = await db
        .prepare(`SELECT pm.favourites, pm.reblogs, pm.instance FROM ap_pool_metrics pm
          JOIN posts p ON p.id = pm.post_id WHERE p.ap_object_id = ?`)
        .bind(OBJECT_ID)
        .first<{ favourites: number; reblogs: number; instance: string }>();
      assert.equal(metrics?.favourites, 0);
      assert.equal(metrics?.reblogs, 0);
      assert.equal(metrics?.instance, DOMAIN);
      const author = await db
        .prepare('SELECT preferred_username, domain, summary FROM ap_actors WHERE actor_url = ?')
        .bind(ACTOR_URL)
        .first<{ preferred_username: string; domain: string }>();
      assert.equal(author?.preferred_username, 'alice');
      assert.equal(author?.domain, DOMAIN);
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('stores a discovered 200+ character Note as a sanitized preview only', async () => {
    const db = createTestDatabase();
    await seedActor(db, ACTOR_URL, DOMAIN);
    const body = '長'.repeat(250);
    const objectId = `${ACTOR_URL}/statuses/long`;
    const entries = [create(note({ id: objectId, content: `<p>${body}</p><script>alert(1)</script>` }))];
    const stub = stubFetch(apFetch(ACTOR_URL, entries));
    try {
      const result = await runPoolDiscovery(envFor(db));
      assert.equal(result.inserted, 1);
      const post = await db
        .prepare('SELECT text FROM posts WHERE ap_object_id = ?')
        .bind(objectId)
        .first<{ text: string }>();
      assert.ok(post);
      assert.equal(post.text, body.slice(0, 200));
      assert.doesNotMatch(post.text, /<script|alert\(1\)/);
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('stores a Misskey-style Note: contentMap.ja, attachments and Announce reblog proxy', async () => {
    const db = createTestDatabase();
    const actor = 'https://misskey.test/users/mk';
    const noteId = `${actor}/notes/abc`;
    await seedActor(db, actor, 'misskey.test');
    const entries = [
      create({
        id: noteId,
        type: 'Note',
        attributedTo: actor,
        content: '<p>hello</p>',
        contentMap: { ja: '<p>こんにちは、世界！</p>', en: '<p>hello world</p>' },
        published: CREATED_AT,
        to: [PUBLIC],
        attachment: [
          { type: 'Image', mediaType: 'image/png', url: 'https://misskey.test/files/a.png' },
          { type: 'Link', mediaType: 'application/zip', url: 'https://misskey.test/files/game.zip' },
        ],
        tag: [{ name: '#ゲーム' }],
      }),
      { type: 'Announce', object: noteId },
      { type: 'Announce', object: { id: noteId } },
    ];
    const stub = stubFetch(apFetch(actor, entries));
    try {
      const result = await runPoolDiscovery(envFor(db, { AP_POOL_SEED_DOMAINS: 'misskey.test' }));
      assert.equal(result.inserted, 1);
      assert.equal(result.errors, 0);
      const post = await db
        .prepare('SELECT id, text, hashtags FROM posts WHERE ap_object_id = ?')
        .bind(noteId)
        .first<{ id: string; text: string; hashtags: string }>();
      assert.ok(post);
      assert.equal(post.text, 'こんにちは、世界！');
      assert.equal(post.hashtags, '["ゲーム"]');
      const metrics = await db
        .prepare('SELECT reblogs FROM ap_pool_metrics WHERE post_id = ?')
        .bind(post.id)
        .first<{ reblogs: number }>();
      assert.equal(metrics?.reblogs, 2, 'each Announce is one reblog proxy');
      const language = await db
        .prepare('SELECT language FROM ap_pool_language WHERE post_id = ?')
        .bind(post.id)
        .first<{ language: string }>();
      assert.equal(language?.language, 'ja');
      const attachments = await db
        .prepare('SELECT r2_key, kind, position FROM post_attachments WHERE post_id = ? ORDER BY position')
        .bind(post.id)
        .all<{ r2_key: string; kind: string; position: number }>();
      assert.deepEqual(
        attachments.results.map((row) => [row.r2_key, row.kind, row.position]),
        [
          ['https://misskey.test/files/a.png', 'image', 1],
          ['https://misskey.test/files/game.zip', 'document', 2],
        ],
      );
      assert.ok(stub.requests.every((url) => !url.includes('/api/')));
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('follows outbox pages up to the per-actor budget', async () => {
    const db = createTestDatabase();
    const actor = `https://${DOMAIN}/users/busy`;
    await seedActor(db, actor, DOMAIN);
    const page2 = `${actor}/outbox?page=2`;
    const page3 = `${actor}/outbox?page=3`;
    const entries = Array.from({ length: 12 }, (_, index) =>
      create(
        note({
          id: `${actor}/notes/${index}`,
          attributedTo: actor,
          account: { url: actor, acct: 'busy' },
          content: `<p>note ${index}</p>`,
        }),
      ),
    );
    const stub = stubFetch(
      apFetch(actor, [], {
        first: `${actor}/outbox?page=1`,
        pages: new Map([
          [`${actor}/outbox?page=1`, entries.slice(0, 5)],
          [page2, entries.slice(5, 10)],
          [page3, entries.slice(10)],
        ]),
        nextPages: new Map([
          [`${actor}/outbox?page=1`, page2],
          [page2, page3],
        ]),
      }),
    );
    try {
      const result = await runPoolDiscovery(envFor(db));
      assert.equal(result.inserted, 5, 'a single actor cannot consume more than five posts');
      assert.ok(stub.requests.filter((url) => url.includes('outbox?page=')).length <= 3);
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('orders actors by rank and gives seed actors a reserved slot even with rank zero', async () => {
    const db = createTestDatabase();
    const low = `https://${DOMAIN}/users/low`;
    const high = `https://${DOMAIN}/users/high`;
    await seedActor(db, low, DOMAIN, CREATED_AT, 0.001);
    await seedActor(db, high, DOMAIN, CREATED_AT, 0.9);
    const ranked = await selectActorsForDomain(envFor(db), DOMAIN, []);
    assert.deepEqual(
      ranked.map((actor) => actor.actorUrl),
      [high, low],
    );
    const seeds: SeedActor[] = [{ domain: DOMAIN, actorUrl: low, handle: null }];
    const withSeed = await selectActorsForDomain(envFor(db, { AP_POOL_SEED_ACTORS: low }), DOMAIN, seeds);
    assert.deepEqual(
      withSeed.map((actor) => [actor.actorUrl, actor.seed]),
      [
        [low, true],
        [high, false],
      ],
    );
    assert.deepEqual(domainBudgets(40), { general: 24, seed: 16, total: 40 });
    assert.deepEqual(domainBudgets(10), { general: 6, seed: 4, total: 10 });
  });

  it('splits a domain budget so one actor cannot take it all and seeds still appear', async () => {
    const db = createTestDatabase();
    const general = ACTOR_URL;
    const seedActorUrl = `https://${DOMAIN}/users/seed`;
    await seedActor(db, general, DOMAIN, CREATED_AT, 0.9);
    await seedActor(db, seedActorUrl, DOMAIN, CREATED_AT, 0);
    const entriesFor = (actor: string): unknown[] =>
      Array.from({ length: 12 }, (_, index) =>
        create(note({ id: `${actor}/notes/${index}`, attributedTo: actor, content: `<p>${actor} ${index}</p>` })),
      );
    const stub = stubFetch((url) => {
      if (url === general) return apFetch(general, [])(url);
      if (url === seedActorUrl) return apFetch(seedActorUrl, [])(url);
      if (url === `${general}/outbox`) return { body: { orderedItems: entriesFor(general) } };
      if (url === `${seedActorUrl}/outbox`) return { body: { orderedItems: entriesFor(seedActorUrl) } };
      return null;
    });
    try {
      const result = await runPoolDiscovery(envFor(db, { AP_POOL_SEED_ACTORS: seedActorUrl }), {
        maxPostsPerInstance: 10,
      });
      assert.equal(result.inserted, 9, 'general 5 (per-actor cap) plus the 4-slot seed quota');
      const byActor = await db
        .prepare(
          `SELECT p.actor_id, COUNT(*) AS count FROM posts p JOIN ap_pool_metrics pm ON pm.post_id = p.id
           GROUP BY p.actor_id ORDER BY p.actor_id`,
        )
        .all<{ actor_id: string; count: number }>();
      assert.deepEqual(
        byActor.results.map((row) => ({ actor_id: row.actor_id, count: row.count })),
        [
          { actor_id: general, count: 5 },
          { actor_id: seedActorUrl, count: 4 },
        ],
      );
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('keeps seed domains ahead of discovered domains under both instance caps', async () => {
    const db = createTestDatabase();
    const seeds = [
      'mstdn.jp',
      'mstdn.plus',
      'mastodon.social',
      'fosssocial.example',
      'extra-1.example',
      'extra-2.example',
    ];
    const env = envFor(db, { AP_POOL_SEED_DOMAINS: seeds.join(',') });
    assert.deepEqual((await discoverInstances(env, 4)).slice(0, 4), seeds.slice(0, 4));
    const twenty = await discoverInstances(env, 20);
    assert.ok(twenty.includes('mstdn.jp'));
    assert.ok(twenty.includes('mstdn.plus'));
    assert.ok(!SEED_DOMAINS.includes('mastodon.jp'), 'the dead Japanese seed must stay removed');
    for (const domain of ['mstdn.jp', 'mstdn.plus']) {
      const stub = stubFetch(() => null);
      try {
        const result = await runPoolDiscovery(envFor(db, { AP_POOL_SEED_DOMAINS: domain }), { maxInstances: 4 });
        assert.equal(result.instances, 1);
      } finally {
        stub.restore();
      }
    }
  });

  it('respects the insert cap across instances and rolls back an orphan post', async () => {
    const db = createTestDatabase();
    await seedActor(db, ACTOR_URL, DOMAIN);
    const entries = [create(note()), create(note({ id: `${ACTOR_URL}/statuses/2` }))];
    const stub = stubFetch(apFetch(ACTOR_URL, entries));
    try {
      const limited = await runPoolDiscovery(envFor(db), { maxTotal: 1, maxRefreshes: 0 });
      assert.equal(limited.inserted, 1);
      // The collector reports what it found; the unsaved second Note is a skip.
      assert.equal(limited.fetched, 2);
      assert.equal(limited.skipped, 1);
    } finally {
      stub.restore();
      db.close();
    }
    // A fresh database: the failed metrics insert must roll back the post
    // written in the same D1 batch, not merely skip a refresh.
    const rollbackDb = createTestDatabase();
    await seedActor(rollbackDb, ACTOR_URL, DOMAIN);
    const failed = stubFetch(apFetch(ACTOR_URL, entries));
    try {
      const result = await runPoolDiscovery(envFor(rollbackDb, { DB: failMetricsBatch(rollbackDb) }));
      assert.equal(result.stored, 0);
      assert.equal(result.errors, 2, 'each failed insert is counted once');
      const posts = await rollbackDb
        .prepare('SELECT COUNT(*) AS count FROM posts WHERE ap_object_id = ?')
        .bind(OBJECT_ID)
        .first<{ count: number }>();
      assert.equal(posts?.count, 0);
    } finally {
      failed.restore();
      rollbackDb.close();
    }
  });

  it('does not write orphan metrics when INSERT OR IGNORE is a no-op', async () => {
    const db = createTestDatabase();
    await seedActor(db, ACTOR_URL, DOMAIN);
    const stub = stubFetch(apFetch(ACTOR_URL, [create(note())]));
    try {
      await db
        .prepare(`INSERT INTO posts (id, user_id, username, text, status, ap_object_id, created_at)
          VALUES (?, 'u1', 'local', 'existing local post', 'published', ?, ?)`)
        .bind('aaaaaaaabb', `${ACTOR_URL}/statuses/different`, CREATED_AT)
        .run();
      const result = await withRandomUuid('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', () => runPoolDiscovery(envFor(db)));
      assert.equal(result.stored, 0);
      assert.equal(result.skipped, 1);
      const metrics = await db
        .prepare('SELECT COUNT(*) AS count FROM ap_pool_metrics WHERE post_id = ?')
        .bind('aaaaaaaabb')
        .first<{ count: number }>();
      assert.equal(metrics?.count, 0);
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('skips known object ids, blocked actors and inbox-origin posts', async () => {
    const db = createTestDatabase();
    await seedActor(db, ACTOR_URL, DOMAIN);
    const stub = stubFetch(apFetch(ACTOR_URL, [create(note())]));
    try {
      await db
        .prepare(`INSERT INTO posts (id, user_id, username, text, status, ap_object_id, created_at)
          VALUES ('already-here', '', 'alice@mastodon.test', 'old copy', 'published', ?, ?)`)
        .bind(OBJECT_ID, CREATED_AT)
        .run();
      const result = await runPoolDiscovery(envFor(db));
      assert.equal(result.stored, 0);
      assert.equal(result.skipped, 1);
      const count = await db
        .prepare('SELECT COUNT(*) AS count FROM posts WHERE ap_object_id = ?')
        .bind(OBJECT_ID)
        .first<{ count: number }>();
      assert.equal(count?.count, 1);

      // A post delivered through the inbox has no metrics row and is not refreshed.
      await db.prepare('DELETE FROM ap_pool_metrics').run();
      const inboxResult = await runPoolDiscovery(envFor(db));
      assert.equal(inboxResult.refreshed, 0);
      assert.equal(inboxResult.skipped, 1);

      await seedLocalUser(db, { id: 'local-1', username: 'local', displayName: 'Local' });
      await db
        .prepare('INSERT INTO ap_blocks (id, local_user_id, actor_url) VALUES (?, ?, ?)')
        .bind('block-1', 'local-1', ACTOR_URL)
        .run();
      const blocked = await runPoolDiscovery(envFor(db));
      assert.equal(blocked.stored, 0);
      assert.equal(blocked.skipped, 1);
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('refreshes counters and lets freshness decay on later runs', async () => {
    const db = createTestDatabase();
    await seedActor(db, ACTOR_URL, DOMAIN);
    const firstNow = Date.parse(CREATED_AT) + 60 * 60 * 1000;
    const secondNow = firstNow + 24 * 60 * 60 * 1000;
    const stub = stubFetch(apFetch(ACTOR_URL, [create(note())]));
    try {
      const first = await withNowAsync(firstNow, () => runPoolDiscovery(envFor(db)));
      assert.equal(first.inserted, 1);
      const initial = await db
        .prepare('SELECT score, fetched_at FROM ap_pool_metrics')
        .first<{ score: number; fetched_at: string }>();
      assert.ok(initial);
      const later = await withNowAsync(secondNow, () => runPoolDiscovery(envFor(db)));
      assert.equal(later.refreshed, 1);
      const decayed = await db
        .prepare('SELECT score, fetched_at FROM ap_pool_metrics')
        .first<{ score: number; fetched_at: string }>();
      assert.ok(decayed);
      assert.equal(decayed.fetched_at, new Date(secondNow).toISOString());
      assert.ok(decayed.score < initial.score);
      const count = await db
        .prepare('SELECT COUNT(*) AS count FROM posts WHERE ap_object_id = ?')
        .bind(OBJECT_ID)
        .first<{ count: number }>();
      assert.equal(count?.count, 1);
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('uses the AP object id so a Delete hides the pooled post', async () => {
    const db = createTestDatabase();
    await seedActor(db, ACTOR_URL, DOMAIN);
    const noteId = `${ACTOR_URL}/notes/123`;
    const stub = stubFetch(apFetch(ACTOR_URL, [create(note({ id: noteId }))]));
    try {
      const result = await runPoolDiscovery(envFor(db));
      assert.equal(result.inserted, 1);
      await handleIncomingActivity(envFor(db), {
        activity: {
          id: `${ACTOR_URL}/activities/delete-123`,
          type: 'Delete',
          actor: ACTOR_URL,
          object: { id: noteId, type: 'Tombstone' },
        },
        actorId: ACTOR_URL,
        username: 'alice',
      });
      const deleted = await db
        .prepare('SELECT status, hidden FROM posts WHERE ap_object_id = ?')
        .bind(noteId)
        .first<{ status: string; hidden: number }>();
      assert.equal(deleted?.status, 'deleted');
      assert.equal(deleted?.hidden, 1);
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('stores the detected language for locale-aware ranking', async () => {
    const db = createTestDatabase();
    await seedActor(db, ACTOR_URL, DOMAIN);
    const stub = stubFetch(apFetch(ACTOR_URL, [create(note({ content: '<p>日本語の投稿</p>' }))]));
    try {
      const result = await runPoolDiscovery(envFor(db));
      assert.equal(result.inserted, 1);
      const row = await db.prepare('SELECT language FROM ap_pool_language').first<{ language: string }>();
      assert.equal(row?.language, 'ja');
      assert.equal(preferredPoolLanguage({}), 'ja');
      assert.equal(preferredPoolLanguage({ AP_POOL_PREFERRED_LANGUAGE: 'en,ja' }), 'en');
    } finally {
      stub.restore();
      db.close();
    }
  });

  it('prunes only old remote pool rows and their metrics', async () => {
    const db = createTestDatabase();
    try {
      const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      for (const [id, createdAt, userId, objectId] of [
        ['old-remote', old, '', `${ACTOR_URL}/statuses/old`],
        ['new-remote', CREATED_AT, '', `${ACTOR_URL}/statuses/new`],
        ['old-local', old, 'u1', null],
      ] as const) {
        await db
          .prepare(`INSERT INTO posts (id, user_id, username, text, status, ap_object_id, created_at)
            VALUES (?, ?, 'alice', 'post', 'published', ?, ?)`)
          .bind(id, userId, objectId, createdAt)
          .run();
        await db
          .prepare(`INSERT INTO ap_pool_metrics (post_id, instance, score, fetched_at) VALUES (?, ?, 1, ?)`)
          .bind(id, DOMAIN, createdAt)
          .run();
        await db.prepare('INSERT INTO ap_pool_language (post_id, language) VALUES (?, ?)').bind(id, 'ja').run();
      }
      assert.equal(await prunePool(envFor(db)), 2);
      const posts = await db
        .prepare("SELECT id FROM posts WHERE id IN ('old-remote', 'new-remote', 'old-local') ORDER BY id")
        .all<{ id: string }>();
      assert.deepEqual(
        posts.results.map((row) => row.id),
        ['new-remote', 'old-local'],
      );
    } finally {
      db.close();
    }
  });

  it('detaches local replies before deleting a stale pool post', async () => {
    const db = createTestDatabase();
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    try {
      await db
        .prepare(`INSERT INTO posts (id, user_id, username, text, status, ap_object_id, created_at)
          VALUES ('pool-parent', '', 'alice@mastodon.test', 'from pool', 'published', ?, ?)`)
        .bind(`${ACTOR_URL}/statuses/parent`, old)
        .run();
      await db
        .prepare('INSERT INTO ap_pool_metrics (post_id, instance, score, fetched_at) VALUES (?, ?, 1, ?)')
        .bind('pool-parent', DOMAIN, old)
        .run();
      await db
        .prepare(`INSERT INTO posts (id, user_id, username, text, status, parent_id, root_id, created_at)
          VALUES ('local-child', 'u1', 'local', 'a local reply', 'published', 'pool-parent', 'pool-parent', ?)`)
        .bind(CREATED_AT)
        .run();
      assert.equal(await prunePool(envFor(db)), 2);
      const reply = await db
        .prepare('SELECT parent_id, root_id FROM posts WHERE id = ?')
        .bind('local-child')
        .first<{ parent_id: string | null; root_id: string | null }>();
      assert.equal(reply?.parent_id, null);
      assert.equal(reply?.root_id, null);
    } finally {
      db.close();
    }
  });

  it('keeps a pool post refreshed recently even when the post itself is old', async () => {
    const db = createTestDatabase();
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    try {
      for (const [id, fetchedAt] of [
        ['stale-pool', old],
        ['refreshed-pool', new Date().toISOString()],
      ] as const) {
        await db
          .prepare(`INSERT INTO posts (id, user_id, username, text, status, ap_object_id, created_at)
            VALUES (?, '', 'alice@mastodon.test', 'from pool', 'published', ?, ?)`)
          .bind(id, `${ACTOR_URL}/statuses/${id}`, old)
          .run();
        await db
          .prepare('INSERT INTO ap_pool_metrics (post_id, instance, score, fetched_at) VALUES (?, ?, 1, ?)')
          .bind(id, DOMAIN, fetchedAt)
          .run();
      }
      assert.equal(await prunePool(envFor(db)), 2);
      const remaining = await db
        .prepare("SELECT id FROM posts WHERE id IN ('stale-pool', 'refreshed-pool')")
        .all<{ id: string }>();
      assert.deepEqual(
        remaining.results.map((row) => row.id),
        ['refreshed-pool'],
      );
    } finally {
      db.close();
    }
  });

  it('keeps Mastodon REST media_attachments and AP Note attachments through normalization', () => {
    const rest = normalizeMastodonStatus(
      status({
        media_attachments: [
          { type: 'image', url: `https://${DOMAIN}/media/a.png` },
          { type: 'unknown', url: `https://${DOMAIN}/media/game.zip` },
        ],
      }),
      actorInfo(),
      BASE,
    );
    assert.deepEqual(rest?.attachments, [
      { url: `https://${DOMAIN}/media/a.png`, kind: 'image' },
      { url: `https://${DOMAIN}/media/game.zip`, kind: 'document' },
    ]);
    const noteResult = normalizeMastodonStatus(
      status({
        attachment: [{ type: 'Video', url: { href: `https://${DOMAIN}/media/v.mp4` } }],
      }),
      actorInfo(),
      BASE,
    );
    assert.deepEqual(noteResult?.attachments, [{ url: `https://${DOMAIN}/media/v.mp4`, kind: 'video' }]);
    assert.deepEqual(normalizeMastodonStatus(status(), actorInfo(), BASE)?.attachments, []);
  });

  it('stores media_attachments of a discovered Mastodon status', async () => {
    const db = createTestDatabase();
    await seedActor(db, ACTOR_URL, DOMAIN);
    const restore = stubFetch(
      statusOutboxFetch([
        status({
          media_attachments: [
            { type: 'image', url: `https://${DOMAIN}/media/a.png` },
            { type: 'video', url: `https://${DOMAIN}/media/v.mp4` },
            { type: 'unknown', url: `https://${DOMAIN}/media/game.zip` },
            { type: 'image', url: 'javascript:alert(1)' },
          ],
        }),
      ]),
    );
    try {
      const result = await runPoolDiscovery(envFor(db));
      assert.equal(result.inserted, 1);
      const rows = await db
        .prepare(`SELECT r2_key, kind, position FROM post_attachments
                  WHERE post_id = (SELECT id FROM posts WHERE ap_object_id = ?) ORDER BY position`)
        .bind(OBJECT_ID)
        .all<{ r2_key: string; kind: string; position: number }>();
      assert.deepEqual(
        rows.results.map((row) => ({ ...row })),
        [
          { r2_key: `https://${DOMAIN}/media/a.png`, kind: 'image', position: 1 },
          { r2_key: `https://${DOMAIN}/media/v.mp4`, kind: 'video', position: 2 },
          { r2_key: `https://${DOMAIN}/media/game.zip`, kind: 'document', position: 3 },
        ],
      );
    } finally {
      restore.restore();
      db.close();
    }
  });

  it('keeps attachments from a non-Mastodon outbox', async () => {
    const db = createTestDatabase();
    const actor = 'https://social.test/users/bob';
    const noteId = `${actor}/notes/1`;
    await seedActor(db, actor, 'social.test');
    const restore = stubFetch(
      apFetch(actor, [
        create({
          id: noteId,
          type: 'Note',
          attributedTo: actor,
          content: '<p>From an outbox</p>',
          published: CREATED_AT,
          to: [PUBLIC],
          attachment: [{ type: 'Image', url: { href: 'https://social.test/media/a.png' } }],
        }),
      ]),
    );
    try {
      const result = await runPoolDiscovery(envFor(db, { AP_POOL_SEED_DOMAINS: 'social.test' }));
      assert.equal(result.inserted, 1);
      const attachments = await db
        .prepare(`SELECT r2_key, kind FROM post_attachments
                  WHERE post_id = (SELECT id FROM posts WHERE ap_object_id = ?)`)
        .bind(noteId)
        .all<{ r2_key: string; kind: string }>();
      assert.deepEqual(
        attachments.results.map((row) => ({ ...row })),
        [{ r2_key: 'https://social.test/media/a.png', kind: 'image' }],
      );
    } finally {
      restore.restore();
      db.close();
    }
  });

  it('backfills remote attachments on refresh without duplicating rows', async () => {
    const db = createTestDatabase();
    await seedActor(db, ACTOR_URL, DOMAIN);
    const firstNow = Date.parse(CREATED_AT) + 60 * 60 * 1000;
    const secondNow = firstNow + 60 * 60 * 1000;
    const restore = stubFetch(
      statusOutboxFetch([status({ attachment: [{ type: 'Image', url: `https://${DOMAIN}/media/new.png` }] })]),
    );
    try {
      const first = await withNowAsync(firstNow, () => runPoolDiscovery(envFor(db)));
      assert.equal(first.inserted, 1);
      const second = await withNowAsync(secondNow, () => runPoolDiscovery(envFor(db)));
      assert.equal(second.refreshed, 1);
      const attachments = await db
        .prepare(`SELECT r2_key, kind, position FROM post_attachments
                  WHERE post_id = (SELECT id FROM posts WHERE ap_object_id = ?)`)
        .bind(OBJECT_ID)
        .all<{ r2_key: string; kind: string; position: number }>();
      assert.deepEqual(
        attachments.results.map((row) => ({ ...row })),
        [{ r2_key: `https://${DOMAIN}/media/new.png`, kind: 'image', position: 1 }],
      );
    } finally {
      restore.restore();
      db.close();
    }
  });
});
