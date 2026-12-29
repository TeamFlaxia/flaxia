import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, beforeEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Bindings, Variables } from '../functions/api/types.ts';
import type { User } from '../functions/lib/auth.ts';
import { createTestDatabase, type TestDatabase } from './helpers/d1.ts';

// The shared test adapter's `all()` has no `success` flag, while the route
// handlers check it exactly like real D1. Add the flag locally so the real
// handlers can run against the in-memory database.
type TestStatement = ReturnType<TestDatabase['prepare']>;
type AllResult<T> = { results: T[]; success: boolean };

function wrapStatement(statement: TestStatement): TestStatement {
  return {
    bind: (...values: unknown[]) => wrapStatement(statement.bind(...values)),
    first: <T>() => statement.first<T>(),
    all: async <T>() => ({ ...(await statement.all<T>()), success: true }) as AllResult<T> as { results: T[] },
    run: () => statement.run(),
  };
}

function wrapDb(database: TestDatabase): TestDatabase {
  return {
    prepare: (sql: string) => wrapStatement(database.prepare(sql)),
    batch: (statements: TestStatement[]) => database.batch(statements),
    exec: (sql: string) => database.exec(sql),
    close: () => database.close(),
  };
}

// Route modules use extensionless relative imports for the Worker bundler;
// Node needs a resolver shim to load the same modules for behavioural tests
// (same pattern as tests/post-visibility.test.ts).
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

const { default: tagsRouter } = await import('../functions/api/routes/tags.ts');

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
const CAROL: User = {
  id: 'carol',
  email: 'carol@test.com',
  username: 'carol',
  display_name: 'Carol',
  bio: '',
  created_at: NOW,
};

const databases: TestDatabase[] = [];
let db: TestDatabase;

beforeEach(() => {
  db = createTestDatabase();
  databases.push(db);
  // 0002 seeds demo posts; keep the fixture isolated from them.
  db.prepare('DELETE FROM posts').run();
  for (const user of [ALICE, BOB, CAROL]) {
    db.prepare(
      `INSERT INTO users (id, email, password_hash, username, display_name, bio, created_at)
       VALUES (?, ?, '', ?, ?, '', ?)`,
    )
      .bind(user.id, user.email, user.username, user.display_name, NOW)
      .run();
  }
  // Carol follows Alice; Bob does not.
  db.prepare('INSERT INTO follows (follower_id, followee_id) VALUES (?, ?)').bind(CAROL.id, ALICE.id).run();
});

after(() => {
  for (const database of databases) database.close();
});

function envFor(database: TestDatabase): Bindings {
  return { DB: wrapDb(database) as unknown as Bindings['DB'] } as Bindings;
}

function appFor(viewer: User | null): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    if (viewer) c.set('user', viewer);
    await next();
  });
  app.route('/', tagsRouter);
  return app;
}

type SeedPost = {
  id: string;
  author?: User;
  text: string;
  hashtags?: string[];
  aiTags?: string[] | null;
  visibility?: 'public' | 'unlisted' | 'private' | 'direct';
  mentions?: unknown[];
  parentId?: string | null;
  status?: string;
  hidden?: number;
  actorId?: string | null;
  createdAt?: string;
};

async function seedPost(post: SeedPost): Promise<void> {
  const author = post.author ?? ALICE;
  const createdAt = post.createdAt ?? NOW;
  await db
    .prepare(
      `INSERT INTO posts
         (id, user_id, username, text, hashtags, ai_tags, mentions, visibility, parent_id,
          status, hidden, actor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      post.id,
      author.id,
      author.username,
      post.text,
      JSON.stringify(post.hashtags ?? []),
      post.aiTags === undefined || post.aiTags === null ? '[]' : JSON.stringify(post.aiTags),
      JSON.stringify(post.mentions ?? []),
      post.visibility ?? 'public',
      post.parentId ?? null,
      post.status ?? 'published',
      post.hidden ?? 0,
      post.actorId ?? null,
      createdAt,
    )
    .run();
}

async function getTagPosts(
  viewer: User | null,
  path: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await appFor(viewer).request(`http://localhost${path}`, {}, envFor(db));
  const body = (await response.json()) as Record<string, unknown>;
  return { status: response.status, body };
}

function ids(body: Record<string, unknown>): string[] {
  return (body.posts as Array<{ id: string }>).map((post) => post.id);
}

describe('GET /api/tags/:tag/posts', () => {
  it('matches hashtags case-insensitively and includes ai_tags', async () => {
    await seedPost({ id: 'hash', text: 'hello #Flaxia', hashtags: ['Flaxia'], createdAt: '2026-11-26T00:00:03.000Z' });
    await seedPost({
      id: 'ai',
      text: 'ai tagged post',
      aiTags: ['Flaxia'],
      createdAt: '2026-11-26T00:00:02.000Z',
    });
    await seedPost({ id: 'other', text: 'nothing here', createdAt: '2026-11-26T00:00:01.000Z' });

    const { status, body } = await getTagPosts(null, '/tags/flAxiA/posts');
    assert.equal(status, 200);
    assert.equal(body.tag, 'flAxiA');
    assert.deepEqual(ids(body), ['hash', 'ai']);
    assert.deepEqual(body.posts, (await (await getTagPosts(null, '/tags/Flaxia/posts')).body).posts);
  });

  it('accepts a leading # (including URL-encoded) and trims whitespace', async () => {
    await seedPost({ id: 'tagged', text: 'post #TestTag', hashtags: ['TestTag'] });

    assert.equal((await getTagPosts(null, `/tags/${encodeURIComponent('#TestTag')}/posts`)).status, 200);
    assert.deepEqual(ids((await getTagPosts(null, `/tags/${encodeURIComponent('#TestTag')}/posts`)).body), ['tagged']);
    assert.deepEqual(ids((await getTagPosts(null, `/tags/${encodeURIComponent(' TestTag ')}/posts`)).body), ['tagged']);
  });

  it('handles invalid or missing ai_tags JSON without failing', async () => {
    // Migration does not validate JSON, so a hostile/garbled ai_tags value
    // must not make json_each throw.
    db.prepare(
      `INSERT INTO posts (id, user_id, username, text, hashtags, ai_tags, mentions, visibility, status, hidden, created_at)
       VALUES ('garbled', 'alice', 'alice', 'garbled ai tags', '["safe"]', 'not-json', '[]', 'public', 'published', 0, ?)`,
    )
      .bind(NOW)
      .run();

    const { status, body } = await getTagPosts(null, '/tags/safe/posts');
    assert.equal(status, 200);
    assert.deepEqual(ids(body), ['garbled']);
    const missing = await getTagPosts(null, '/tags/unknown/posts');
    assert.equal(missing.status, 200);
  });

  it('excludes hidden, unpublished, replies, and remote posts', async () => {
    await seedPost({ id: 'visible', text: '#scope visible', hashtags: ['scope'] });
    await seedPost({ id: 'hidden', text: '#scope hidden', hashtags: ['scope'], hidden: 1 });
    await seedPost({ id: 'draft', text: '#scope draft', hashtags: ['scope'], status: 'draft' });
    await seedPost({ id: 'reply', text: '#scope reply', hashtags: ['scope'], parentId: 'visible' });
    await seedPost({
      id: 'remote',
      text: '#scope remote',
      hashtags: ['scope'],
      actorId: 'https://remote.example/users/alice',
    });

    const { status, body } = await getTagPosts(null, '/tags/scope/posts');
    assert.equal(status, 200);
    assert.deepEqual(ids(body), ['visible']);
  });

  it('applies per-viewer visibility for private and direct posts', async () => {
    await seedPost({ id: 'pub', text: '#vis public', hashtags: ['vis'] });
    await seedPost({ id: 'priv', text: '#vis private', hashtags: ['vis'], visibility: 'private' });
    await seedPost({
      id: 'direct',
      text: '#vis direct',
      hashtags: ['vis'],
      visibility: 'direct',
      mentions: [{ user_id: BOB.id }],
    });

    assert.deepEqual(ids((await getTagPosts(null, '/tags/vis/posts')).body), ['pub']);
    assert.deepEqual(ids((await getTagPosts(BOB, '/tags/vis/posts')).body), ['pub', 'direct']);
    assert.deepEqual(ids((await getTagPosts(CAROL, '/tags/vis/posts')).body), ['pub', 'priv']);
    assert.deepEqual(ids((await getTagPosts(ALICE, '/tags/vis/posts')).body), ['pub', 'priv', 'direct']);
  });

  it('excludes authors blocked by the signed-in viewer', async () => {
    await seedPost({ id: 'alice-post', author: ALICE, text: '#blocked', hashtags: ['blocked'] });
    await seedPost({ id: 'bob-post', author: BOB, text: '#blocked', hashtags: ['blocked'] });
    db.prepare('INSERT INTO blocks (blocker_id, blocked_id) VALUES (?, ?)').bind(BOB.id, ALICE.id).run();

    assert.deepEqual(ids((await getTagPosts(BOB, '/tags/blocked/posts')).body), ['bob-post']);
    assert.equal(ids((await getTagPosts(null, '/tags/blocked/posts')).body).length, 2);
  });

  it('paginates with a created_at cursor without duplicates', async () => {
    await seedPost({ id: 'p1', text: '#page one', hashtags: ['page'], createdAt: '2026-11-26T00:00:01.000Z' });
    await seedPost({ id: 'p2', text: '#page two', hashtags: ['page'], createdAt: '2026-11-26T00:00:02.000Z' });
    await seedPost({ id: 'p3', text: '#page three', hashtags: ['page'], createdAt: '2026-11-26T00:00:03.000Z' });

    const first = await getTagPosts(null, '/tags/page/posts?limit=2');
    assert.equal(first.status, 200);
    assert.deepEqual(ids(first.body), ['p3', 'p2']);
    assert.equal(first.body.nextCursor, '2026-11-26T00:00:02.000Z');

    const second = await getTagPosts(
      null,
      `/tags/page/posts?limit=2&cursor=${encodeURIComponent(String(first.body.nextCursor))}`,
    );
    assert.equal(second.status, 200);
    assert.deepEqual(ids(second.body), ['p1']);
    assert.equal(second.body.nextCursor, null);
    assert.equal(new Set([...ids(first.body), ...ids(second.body)]).size, 3);
  });

  it('returns an empty list for an unknown tag', async () => {
    const { status, body } = await getTagPosts(null, '/tags/nobodyusesthis/posts');
    assert.equal(status, 200);
    assert.deepEqual(body, { tag: 'nobodyusesthis', posts: [], nextCursor: null });
  });

  it('validates tag and limit parameters', async () => {
    await seedPost({ id: 'ok', text: '#valid', hashtags: ['valid'] });

    for (const path of [
      '/tags/bad-tag/posts',
      `/tags/${'a'.repeat(21)}/posts`,
      `/tags/${'%20'}/posts`,
      '/tags/%E3%81%82%E3%81%82/posts?limit=0',
    ]) {
      assert.equal((await getTagPosts(null, path)).status, 400, path);
    }
    for (const limit of ['0', '51', 'abc', '1.5']) {
      assert.equal((await getTagPosts(null, `/tags/valid/posts?limit=${limit}`)).status, 400, limit);
    }
    // Japanese tags are valid (same charset as the composer hashtag regex).
    assert.deepEqual(ids((await getTagPosts(null, `/tags/${encodeURIComponent('ああ')}/posts`)).body), []);
  });
});
