// Blocking must hold across post read paths and engagement, not just the main
// chronological timeline. These tests run the real Hono routers against the
// real migrations in an in-memory D1-compatible database.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, beforeEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Bindings, Variables } from '../functions/api/types.ts';
import type { User } from '../functions/lib/auth.ts';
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

const { feed } = await import('../functions/api/routes/posts/feed.ts');
const { engagement } = await import('../functions/api/routes/posts/engagement.ts');
const { relationships } = await import('../functions/api/routes/users/relationships.ts');

type AppEnv = { Bindings: Bindings; Variables: Variables };

const NOW = '2026-11-26T00:00:00.000Z';

const ALICE: User = {
  id: 'alice',
  email: 'alice@test.com',
  username: 'alice',
  display_name: 'Alice',
  bio: '',
  created_at: NOW,
};
const BOB: User = {
  id: 'bob',
  email: 'bob@test.com',
  username: 'bob',
  display_name: 'Bob',
  bio: '',
  created_at: NOW,
};

const databases: TestDatabase[] = [];
let db: TestDatabase;

function wrapStatement(statement: ReturnType<TestDatabase['prepare']>): ReturnType<TestDatabase['prepare']> {
  return {
    bind: (...values: unknown[]) => wrapStatement(statement.bind(...values)),
    first: <T>() => statement.first<T>(),
    all: async <T>() => ({ ...(await statement.all<T>()), success: true }) as { results: T[] },
    run: () => statement.run(),
  };
}

function wrapDb(database: TestDatabase): TestDatabase {
  return {
    prepare: (sql: string) => wrapStatement(database.prepare(sql)),
    batch: (statements: ReturnType<TestDatabase['prepare']>[]) => database.batch(statements),
    exec: (sql: string) => database.exec(sql),
    close: () => database.close(),
  };
}

beforeEach(() => {
  db = createTestDatabase();
  databases.push(db);
  // Early migrations seed demo posts; start from a clean slate.
  for (const table of ['posts', 'notifications', 'bookmarks', 'blocks', 'follows']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  for (const user of [ALICE, BOB]) {
    db.prepare(
      `INSERT INTO users (id, email, password_hash, username, display_name, bio, created_at)
       VALUES (?, ?, '', ?, ?, '', ?)`,
    )
      .bind(user.id, user.email, user.username, user.display_name, NOW)
      .run();
    db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)')
      .bind(`${user.id}-session`, user.id, '2099-01-01T00:00:00.000Z')
      .run();
  }
});

after(() => {
  for (const database of databases) database.close();
});

function envFor(): Bindings {
  const kv = new Map<string, string>();
  return {
    DB: wrapDb(db) as unknown as Bindings['DB'],
    CACHE: {
      get: async (key: string) => kv.get(key) ?? null,
      put: async (key: string, value: string) => void kv.set(key, value),
      delete: async (key: string) => void kv.delete(key),
    },
  } as unknown as Bindings;
}

function appFor(route: Hono<AppEnv>, viewer: User | null): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('user', viewer);
    await next();
  });
  app.route('/', route);
  return app;
}

async function requestJson(
  app: Hono<AppEnv>,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await app.request(`http://localhost${path}`, init, envFor());
  const text = await response.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { text };
  }
  return { status: response.status, body };
}

function seedPost(id: string, author: User, hashtags: string[] = []): void {
  db.prepare(
    `INSERT INTO posts (id, user_id, username, text, hashtags, mentions, status, visibility, created_at)
     VALUES (?, ?, ?, ?, ?, '[]', 'published', 'public', ?)`,
  )
    .bind(id, author.id, author.username, `post ${id}`, JSON.stringify(hashtags), NOW)
    .run();
}

function block(blocker: User, blocked: User): void {
  db.prepare('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?, ?)').bind(blocker.id, blocked.id).run();
}

describe('block enforcement across read and engagement paths', () => {
  it('hides blocked authors from the ?username= timeline and hashtag count', async () => {
    seedPost('bob-1', BOB, ['shared']);
    seedPost('alice-1', ALICE, ['shared']);
    block(ALICE, BOB);

    const app = appFor(feed, ALICE);
    const byUser = await requestJson(app, '/posts?username=bob');
    assert.equal(byUser.status, 200);
    assert.deepEqual(
      (byUser.body.posts as Array<{ id: string }>).map((p) => p.id),
      [],
    );

    const byHashtag = await requestJson(app, '/posts?hashtag=shared');
    assert.equal(byHashtag.status, 200);
    assert.deepEqual(
      (byHashtag.body.posts as Array<{ id: string }>).map((p) => p.id),
      ['alice-1'],
    );
    assert.equal(byHashtag.body.count, 1);

    // Anonymous viewers and unblocked viewers still see Bob's posts.
    const anon = await requestJson(appFor(feed, null), '/posts?username=bob');
    assert.equal((anon.body.posts as Array<{ id: string }>).length, 1);
  });

  it('rejects engagement on a blocked author’s post without creating a notification', async () => {
    seedPost('bob-2', BOB);
    block(ALICE, BOB);

    const app = appFor(engagement, ALICE);
    const res = await requestJson(app, '/posts/bob-2/fresh', { method: 'POST' });
    assert.equal(res.status, 404);

    const notif = await db.prepare("SELECT 1 FROM notifications WHERE user_id = 'bob' AND post_id = 'bob-2'").first();
    assert.equal(notif, null);
  });

  it('hides blocked authors from /api/bookmarks', async () => {
    seedPost('bob-3', BOB);
    db.prepare('INSERT INTO bookmarks (user_id, post_id, created_at) VALUES (?, ?, ?)')
      .bind(ALICE.id, 'bob-3', NOW)
      .run();
    block(ALICE, BOB);

    const res = await requestJson(appFor(engagement, ALICE), '/bookmarks');
    assert.equal(res.status, 200);
    assert.deepEqual(
      (res.body.posts as Array<{ id: string }>).map((p) => p.id),
      [],
    );
  });

  it('supports blocking and unblocking via /api/users/:username/block', async () => {
    db.prepare('INSERT INTO follows (follower_id, followee_id) VALUES (?, ?)').bind(ALICE.id, BOB.id).run();

    const app = appFor(relationships, ALICE);
    const blocked = await requestJson(app, '/users/bob/block', { method: 'POST' });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.blocking, true);
    assert.ok(
      await db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').bind(ALICE.id, BOB.id).first(),
    );
    assert.equal(
      await db
        .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?')
        .bind(ALICE.id, BOB.id)
        .first(),
      null,
    );

    const unblocked = await requestJson(app, '/users/bob/block', { method: 'DELETE' });
    assert.equal(unblocked.status, 200);
    assert.equal(unblocked.body.blocking, false);
    assert.equal(
      await db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').bind(ALICE.id, BOB.id).first(),
      null,
    );
  });
});
