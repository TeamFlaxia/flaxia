// Admin "force federation scan": admin-only trigger, PageRank recompute,
// full-sized AP discovery that ignores the viewer cooldown.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, beforeEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import { ONDEMAND_COOLDOWN_KEY } from '../functions/api/routes/federated-discovery.ts';
import type { Bindings, Variables } from '../functions/api/types.ts';
import type { PoolResult } from '../functions/lib/activitypub/ap-pool.ts';
import {
  ADMIN_SCAN_OPTIONS,
  FORCED_SCAN_LOCK_KEY,
  runForcedFederationScan,
} from '../functions/lib/activitypub/forced-scan.ts';
import { createTestDatabase, type TestDatabase } from './helpers/d1.ts';

// Route modules use extensionless relative imports for the Worker bundler.
register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.') && !/\\.[a-z]+$/i.test(specifier)) {
      return nextResolve(specifier + '.ts', context);
    }
    throw error;
  }
}
`),
);

const { default: admin } = await import('../functions/api/routes/admin.ts');

type AppEnv = { Bindings: Bindings; Variables: Variables };
type TestStatement = ReturnType<TestDatabase['prepare']>;

function wrapStatement(statement: TestStatement): TestStatement {
  return {
    bind: (...values: unknown[]) => wrapStatement(statement.bind(...values)),
    first: <T>() => statement.first<T>(),
    all: async <T>() => ({ ...(await statement.all<T>()), success: true }) as { results: T[] },
    run: () => statement.run(),
  } as TestStatement;
}

const databases: TestDatabase[] = [];
let db: TestDatabase;
let queries = 0;

function wrappedDb(database: TestDatabase): TestDatabase {
  return {
    prepare(sql: string) {
      queries++;
      return wrapStatement(database.prepare(sql));
    },
    batch: (statements: TestStatement[]) => database.batch(statements),
    exec: (sql: string) => database.exec(sql),
    close: () => database.close(),
  };
}

const DOMAIN = 'mstdn.test';
const ACTOR_URL = `https://${DOMAIN}/users/alice`;
const LOCAL_ACTOR = 'https://flaxia.app/api/actors/operator';
const OBJECT_ID = `${ACTOR_URL}/statuses/1`;
const CREATED_AT = new Date(Date.now() - 60 * 60 * 1000).toISOString();

beforeEach(() => {
  db = createTestDatabase();
  databases.push(db);
  queries = 0;
  db.prepare(
    `INSERT INTO users (id, email, password_hash, username, display_name)
     VALUES ('local-1', 'local@test.com', '', 'operator', 'Operator')`,
  ).run();
  // A locally observed remote follower gives PageRank one real edge.
  db.prepare(
    `INSERT INTO ap_followers (id, local_user_id, actor_url, inbox_url)
     VALUES ('follower-1', 'local-1', ?, ?)`,
  )
    .bind(ACTOR_URL, `${ACTOR_URL}/inbox`)
    .run();
});

after(() => {
  for (const database of databases) database.close();
});

function envFor(): Bindings {
  return {
    DB: wrappedDb(db) as unknown as Bindings['DB'],
    BASE_URL: 'https://flaxia.app',
    ENVIRONMENT: 'test',
    AP_POOL_SEED_DOMAINS: DOMAIN,
    AP_POOL_SEED_ACTORS: ACTOR_URL,
    AP_POOL_PREFERRED_LANGUAGE: 'ja',
  } as Bindings;
}

function appFor(role: string | null): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('user', role === null ? null : ({ id: 'admin-id', username: 'operator', role } as Variables['user']));
    await next();
  });
  app.route('/api/admin', admin);
  return app;
}

function postScan(app: Hono<AppEnv>) {
  return app.request('/api/admin/federation/force-scan', { method: 'POST' }, envFor());
}

function stubFetch(): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === ACTOR_URL) {
      return new Response(
        JSON.stringify({ id: ACTOR_URL, type: 'Person', inbox: `${ACTOR_URL}/inbox`, outbox: `${ACTOR_URL}/outbox` }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url === `${ACTOR_URL}/outbox`) {
      return new Response(
        JSON.stringify({
          type: 'OrderedCollection',
          orderedItems: [
            {
              type: 'Create',
              object: {
                id: OBJECT_ID,
                type: 'Note',
                attributedTo: ACTOR_URL,
                content: '<p>強制調査のテスト投稿</p>',
                published: CREATED_AT,
                to: ['https://www.w3.org/ns/activitystreams#Public'],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function lockKeys(): Promise<string[]> {
  const rows = await db.prepare('SELECT key FROM ap_discovery_locks').all<{ key: string }>();
  return rows.results.map((row) => row.key);
}

const emptyResult: PoolResult = {
  instances: 0,
  fetched: 0,
  stored: 0,
  inserted: 0,
  refreshed: 0,
  skipped: 0,
  errors: 0,
};

describe('admin forced federation scan', () => {
  it('rejects anonymous, ordinary, and reviewer visitors before any DB work', async () => {
    for (const role of [null, 'user', 'reviewer']) {
      const response = await postScan(appFor(role));
      assert.equal(response.status, role === null ? 401 : 403);
      assert.deepEqual(await lockKeys(), []);
      assert.equal(queries, 0, 'unauthorized visitors must not even prepare a statement');
    }
  });

  it('admin gets ranking + discovery results even with the viewer cooldown set', async () => {
    db.prepare('INSERT INTO ap_discovery_locks (key, owner, expires_at) VALUES (?, ?, ?)')
      .bind(ONDEMAND_COOLDOWN_KEY, 'viewer', Date.now() + 60_000)
      .run();
    const restore = stubFetch();
    try {
      const response = await postScan(appFor('admin'));
      assert.equal(response.status, 200, `expected 200: ${await response.clone().text()}`);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const data = await response.json();
      assert.equal(data.success, true);
      assert.ok(data.ranking.nodes >= 2, 'the follower edge must produce ranked actors');
      assert.ok(data.ranking.edges >= 1);
      assert.equal(typeof data.ranking.updatedAt, 'string');
      assert.ok(data.discovery.instances >= 1);
      assert.ok(data.discovery.fetched >= 1);
      assert.ok(data.discovery.stored >= 1);
      assert.ok(data.discovery.inserted >= 1);
      assert.equal(data.discovery.errors, 0);
      assert.ok(Array.isArray(data.topActors) && data.topActors.length >= 2);
      assert.deepEqual(
        data.topActors.map((actor: { actorId: string }) => actor.actorId).sort(),
        [ACTOR_URL, LOCAL_ACTOR].sort(),
      );
      // The discovered Note and the recomputed ranks are actually persisted.
      const post = await db
        .prepare('SELECT text, ap_object_id FROM posts WHERE ap_object_id = ?')
        .bind(OBJECT_ID)
        .first<{ text: string }>();
      assert.equal(post?.ap_object_id, OBJECT_ID);
      assert.equal(post?.text, '強制調査のテスト投稿');
      const rank = await db
        .prepare('SELECT rank FROM ap_actor_rank WHERE actor_id = ?')
        .bind(ACTOR_URL)
        .first<{ rank: number }>();
      assert.ok(rank && rank.rank > 0);
      // The forced scan uses its own lock and leaves the viewer cooldown alone.
      assert.deepEqual(await lockKeys(), [ONDEMAND_COOLDOWN_KEY]);
    } finally {
      restore();
    }
  });

  it('is idempotent: a second run refreshes rather than duplicating the pool row', async () => {
    const restore = stubFetch();
    try {
      const first = await (await postScan(appFor('admin'))).json();
      const second = await (await postScan(appFor('admin'))).json();
      assert.equal(first.success, true);
      assert.equal(second.success, true);
      assert.ok(first.discovery.inserted >= 1);
      assert.equal(first.discovery.refreshed, 0);
      assert.equal(second.discovery.inserted, 0);
      assert.ok(second.discovery.refreshed >= 1);
      const rows = await db.prepare('SELECT id FROM posts WHERE ap_object_id = ?').bind(OBJECT_ID).all();
      assert.equal(rows.results.length, 1);
    } finally {
      restore();
    }
  });

  it('returns 409 while another forced scan holds its own in-flight lock', async () => {
    db.prepare('INSERT INTO ap_discovery_locks (key, owner, expires_at) VALUES (?, ?, ?)')
      .bind(FORCED_SCAN_LOCK_KEY, 'other', Date.now() + 300_000)
      .run();
    const response = await postScan(appFor('admin'));
    assert.equal(response.status, 409);
    assert.match(((await response.json()) as { error: string }).error, /already running/);
    assert.deepEqual(await lockKeys(), [FORCED_SCAN_LOCK_KEY]);
  });

  it('reports storage failures without leaking DB details', async () => {
    const failing = {
      prepare() {
        throw new Error('internal DB detail');
      },
    } as unknown as D1Database;
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
      c.set('user', { id: 'admin-id', username: 'operator', role: 'admin' } as Variables['user']);
      await next();
    });
    app.route('/api/admin', admin);
    const response = await app.request(
      '/api/admin/federation/force-scan',
      { method: 'POST' },
      {
        ...envFor(),
        DB: failing,
      },
    );
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Failed to run federation scan' });
  });
});

describe('forced scan orchestration', () => {
  it('runs ranking before an admin-sized discovery that ignores the on-demand options', async () => {
    db.prepare('INSERT INTO ap_discovery_locks (key, owner, expires_at) VALUES (?, ?, ?)')
      .bind(ONDEMAND_COOLDOWN_KEY, 'viewer', Date.now() + 60_000)
      .run();
    db.prepare('INSERT INTO ap_actor_rank (actor_id, domain, rank, updated_at) VALUES (?, ?, ?, ?)')
      .bind(ACTOR_URL, DOMAIN, 0.75, CREATED_AT)
      .run();
    const calls: string[] = [];
    let seenOptions: unknown = null;
    const outcome = await runForcedFederationScan(
      envFor() as unknown as Parameters<typeof runForcedFederationScan>[0],
      {
        rank: async () => {
          calls.push('rank');
          return { nodes: 2, edges: 1, updatedAt: CREATED_AT };
        },
        discover: async (_env, options) => {
          calls.push('discover');
          seenOptions = options;
          return emptyResult;
        },
      },
    );
    assert.deepEqual(calls, ['rank', 'discover']);
    assert.deepEqual(seenOptions, ADMIN_SCAN_OPTIONS);
    assert.deepEqual(seenOptions, { maxInstances: 20, maxPostsPerInstance: 40, maxTotal: 500, maxRefreshes: 500 });
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.deepEqual(outcome.data.topActors, [{ actorId: ACTOR_URL, domain: DOMAIN, rank: 0.75 }]);
      assert.deepEqual(outcome.data.discovery, emptyResult);
      assert.ok(outcome.data.durationMs >= 0);
    }
    assert.deepEqual(await lockKeys(), [ONDEMAND_COOLDOWN_KEY]);
  });
});
