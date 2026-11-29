// Admin "clear federated timeline": destructive pool reset, admin-only,
// bounded, idempotent, and safe for local posts and inbox-delivered Notes.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, beforeEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import { ONDEMAND_COOLDOWN_KEY, ONDEMAND_LOCK_KEY } from '../functions/api/routes/federated-discovery.ts';
import type { Bindings, Variables } from '../functions/api/types.ts';
import { CLEAR_POST_LIMIT, clearFederatedTimeline } from '../functions/lib/activitypub/clear-federated-timeline.ts';
import { FORCED_SCAN_LOCK_KEY } from '../functions/lib/activitypub/forced-scan.ts';
import { createTestDatabase, type TestDatabase } from './helpers/d1.ts';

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

const ACTOR_URL = 'https://mstdn.test/users/alice';
const OBJECT_ID = `${ACTOR_URL}/statuses/1`;
const CREATED_AT = '2026-10-22T12:00:00.000Z';

function insertPost(id: string, options: { local?: boolean; parent?: string; quote?: string; objectId?: string } = {}) {
  db.prepare(
    `INSERT INTO posts (id, user_id, username, text, status, hidden, parent_id, root_id, quoted_post_id,
      actor_id, ap_object_id, visibility, created_at)
     VALUES (?, ?, ?, 'hello', 'published', 0, ?, ?, ?, ?, ?, 'public', ?)`,
  )
    .bind(
      id,
      options.local ? 'local-1' : '',
      options.local ? 'operator' : `alice@mstdn.test`,
      options.parent ?? null,
      options.parent ?? null,
      options.quote ?? null,
      options.local ? null : ACTOR_URL,
      options.objectId ?? null,
      CREATED_AT,
    )
    .run();
}

function seedPoolPost(id = 'pool-1', objectId = OBJECT_ID): void {
  insertPost(id, { objectId });
  db.prepare(
    'INSERT INTO ap_pool_metrics (post_id, instance, favourites, reblogs, score, fetched_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(id, 'mstdn.test', 7, 3, 1.25, CREATED_AT)
    .run();
  db.prepare('INSERT INTO ap_pool_language (post_id, language) VALUES (?, ?)').bind(id, 'ja').run();
  db.prepare('INSERT INTO post_attachments (post_id, r2_key, kind, position) VALUES (?, ?, ?, ?)')
    .bind(id, 'https://mstdn.test/media/1.png', 'image', 1)
    .run();
}

beforeEach(() => {
  db = createTestDatabase();
  databases.push(db);
  queries = 0;
  db.prepare(
    `INSERT INTO users (id, email, password_hash, username, display_name)
     VALUES ('local-1', 'local@test.com', '', 'operator', 'Operator')`,
  ).run();
  db.prepare('INSERT INTO ap_actors (actor_url, inbox_url, domain, fetched_at) VALUES (?, ?, ?, ?)')
    .bind(ACTOR_URL, `${ACTOR_URL}/inbox`, 'mstdn.test', CREATED_AT)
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

function postClear(app: Hono<AppEnv>) {
  return app.request('/api/admin/federation/clear', { method: 'POST' }, envFor());
}

async function rowExists(table: string, id: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS found FROM ${table} WHERE ${table === 'posts' ? 'id' : 'post_id'} = ?`)
    .bind(id)
    .first<{ found: number }>();
  return row !== null;
}

describe('admin federated timeline clear', () => {
  it('rejects anonymous, ordinary, and reviewer visitors before any DB work', async () => {
    seedPoolPost();
    for (const role of [null, 'user', 'reviewer']) {
      const response = await postClear(appFor(role));
      assert.equal(response.status, role === null ? 401 : 403);
      assert.equal(queries, 0, 'unauthorized visitors must not even prepare a statement');
    }
    assert.equal(await rowExists('posts', 'pool-1'), true);
  });

  it('removes only pool-origin rows, detaching local replies and quotes', async () => {
    seedPoolPost();
    insertPost('local-1', { local: true });
    insertPost('reply-1', { local: true, parent: 'pool-1' });
    insertPost('quote-1', { local: true, quote: 'pool-1' });
    // Delivered through the inbox from a followed actor; no pool metrics row.
    insertPost('inbox-1', { objectId: `${ACTOR_URL}/statuses/2` });
    db.prepare('INSERT INTO ap_discovery_locks (key, owner, expires_at) VALUES (?, ?, ?)')
      .bind(ONDEMAND_COOLDOWN_KEY, 'viewer', Date.now() + 60_000)
      .run();
    db.prepare('INSERT INTO ap_discovery_locks (key, owner, expires_at) VALUES (?, ?, ?)')
      .bind(ONDEMAND_LOCK_KEY, 'viewer', Date.now() + 60_000)
      .run();
    db.prepare('INSERT INTO ap_discovery_locks (key, owner, expires_at) VALUES (?, ?, ?)')
      .bind(FORCED_SCAN_LOCK_KEY, 'stale', Date.now() + 60_000)
      .run();

    const response = await postClear(appFor('admin'));
    assert.equal(response.status, 200, `expected 200: ${await response.clone().text()}`);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), {
      success: true,
      postsRemoved: 1,
      metricsRemoved: 1,
      languageRemoved: 1,
      attachmentsRemoved: 1,
      referencesDetached: 2,
      locksRemoved: 3,
      remotePostsKept: 1,
      poolPostsRemaining: 0,
      feedBehavior: 'chronological-fallback',
    });

    assert.equal(await rowExists('posts', 'pool-1'), false);
    assert.equal(await rowExists('ap_pool_metrics', 'pool-1'), false);
    assert.equal(await rowExists('ap_pool_language', 'pool-1'), false);
    assert.equal(await rowExists('post_attachments', 'pool-1'), false);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM ap_discovery_locks').first<{ n: number }>())?.n, 0);

    // No local content is lost: only the FK pointing at the deleted post goes.
    for (const id of ['local-1', 'reply-1', 'quote-1', 'inbox-1']) {
      assert.equal(await rowExists('posts', id), true, `${id} must survive`);
    }
    const reply = await db
      .prepare('SELECT parent_id, root_id FROM posts WHERE id = ?')
      .bind('reply-1')
      .first<{ parent_id: string | null; root_id: string | null }>();
    assert.equal(reply?.parent_id, null);
    assert.equal(reply?.root_id, null);
    const quote = await db
      .prepare('SELECT quoted_post_id FROM posts WHERE id = ?')
      .bind('quote-1')
      .first<{ quoted_post_id: string | null }>();
    assert.equal(quote?.quoted_post_id, null);
    assert.equal(
      (await db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').bind('local-1').first<{ n: number }>())?.n,
      1,
    );
    assert.equal(
      (
        await db
          .prepare('SELECT COUNT(*) AS n FROM ap_actors WHERE actor_url = ?')
          .bind(ACTOR_URL)
          .first<{ n: number }>()
      )?.n,
      1,
    );
  });

  it('is idempotent: a second clear removes nothing', async () => {
    seedPoolPost();
    const first = await (await postClear(appFor('admin'))).json<{ postsRemoved: number; locksRemoved: number }>();
    const second = await postClear(appFor('admin'));
    const data = await second.json<{
      postsRemoved: number;
      metricsRemoved: number;
      languageRemoved: number;
      attachmentsRemoved: number;
      referencesDetached: number;
      locksRemoved: number;
      feedBehavior: string;
    }>();
    assert.equal(first.postsRemoved, 1);
    assert.equal(first.locksRemoved, 0);
    assert.equal(second.status, 200);
    assert.deepEqual(
      {
        postsRemoved: data.postsRemoved,
        metricsRemoved: data.metricsRemoved,
        languageRemoved: data.languageRemoved,
        attachmentsRemoved: data.attachmentsRemoved,
        referencesDetached: data.referencesDetached,
        locksRemoved: data.locksRemoved,
      },
      {
        postsRemoved: 0,
        metricsRemoved: 0,
        languageRemoved: 0,
        attachmentsRemoved: 0,
        referencesDetached: 0,
        locksRemoved: 0,
      },
    );
    assert.equal(data.feedBehavior, 'empty-until-discovery');
  });

  it('bounds each call and drains the remaining pool on the next call', async () => {
    seedPoolPost('pool-1', `${OBJECT_ID}/1`);
    seedPoolPost('pool-2', `${OBJECT_ID}/2`);
    const helper = clearFederatedTimeline as (db: unknown, limit?: number) => ReturnType<typeof clearFederatedTimeline>;
    const first = await helper(db, 1);
    assert.equal(CLEAR_POST_LIMIT, 500);
    assert.equal(first.postsRemoved, 1);
    assert.equal(first.poolPostsRemaining, 1);
    const second = await helper(db, 1);
    assert.equal(second.postsRemoved, 1);
    assert.equal(second.poolPostsRemaining, 0);
    const third = await helper(db, 1);
    assert.equal(third.postsRemoved, 0);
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
    const response = await app.request('/api/admin/federation/clear', { method: 'POST' }, { ...envFor(), DB: failing });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Failed to clear federated timeline' });
  });
});
