// Server-side hydration of long Fediverse Notes. The full body is returned in
// API responses only: D1 keeps the 200-char preview and KV is never written.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { register } from 'node:module';
import { after, afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Bindings, Variables } from '../functions/api/types.ts';
import { hydrateRemotePostTexts } from '../functions/lib/activitypub/remote-note-text.ts';
import { createTestDatabase, type TestDatabase } from './helpers/d1.ts';

// Route modules use the extensionless relative imports the Worker bundler uses.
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

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const PREVIEW = 'あ'.repeat(200);
const FULL = `${PREVIEW}${'い'.repeat(120)}`;
const OBJECT_URL = 'https://remote.example/users/alice/statuses/1';
const ACTOR = 'https://remote.example/users/alice';
const env = { BASE_URL: 'https://flaxia.app', ENVIRONMENT: 'test' } as const;

const originalFetch = globalThis.fetch;
const databases: TestDatabase[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
});

after(() => {
  for (const database of databases) database.close();
});

function noteFetch(body: unknown = { type: 'Note', content: `<p>${FULL}</p><script>alert(1)</script>` }) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/activity+json' },
    });
  }) as typeof fetch;
  return calls;
}

describe('hydrateRemotePostTexts', () => {
  it('replaces the preview on remote response objects only', async () => {
    const calls = noteFetch();
    const remote = { actor_id: ACTOR, ap_object_id: OBJECT_URL, text: PREVIEW };
    const local = { actor_id: null, ap_object_id: null, text: 'x'.repeat(250) };
    await hydrateRemotePostTexts([local, remote], env);

    assert.deepEqual(
      calls.map((call) => call.url),
      [OBJECT_URL],
      'only the remote Note is fetched',
    );
    assert.equal(remote.text, FULL);
    assert.equal(remote.remote_text_complete, true);
    assert.equal(local.text, 'x'.repeat(250));
    assert.equal('remote_text_complete' in local, false);
    assert.doesNotMatch(remote.text, /<script|alert\(1\)/, 'remote HTML is sanitized');
  });

  it('supports contentMap and caps the body without persisting it', async () => {
    noteFetch({ type: 'Note', contentMap: { es: `<p>${FULL}</p>`, en: `<p>${PREVIEW}</p>` } });
    const post = { actor_id: ACTOR, ap_object_id: OBJECT_URL, text: PREVIEW };
    await hydrateRemotePostTexts([post], env);
    assert.equal(post.text, FULL);
    assert.equal(post.remote_text_complete, true);

    const long = `${PREVIEW}${'z'.repeat(20_000)}`;
    noteFetch({ content: `<p>${long}</p>` });
    const capped = { actor_id: ACTOR, ap_object_id: OBJECT_URL, text: PREVIEW };
    await hydrateRemotePostTexts([capped], env);
    assert.equal(capped.text.length, 10_000);
  });

  it('skips short posts, posts with no object URL and already-complete posts', async () => {
    const calls = noteFetch();
    const posts = [
      { actor_id: ACTOR, ap_object_id: OBJECT_URL, text: 'short' },
      { actor_id: ACTOR, ap_object_id: null, text: PREVIEW },
      { actor_id: ACTOR, ap_object_id: OBJECT_URL, text: PREVIEW, remote_text_complete: true },
    ];
    await hydrateRemotePostTexts(posts, env);
    assert.deepEqual(calls, []);
    assert.equal(posts[2].text, PREVIEW, 'a completed post must not be re-fetched');
  });

  it('fetches a shared object URL once and caps concurrency at three', async () => {
    let active = 0;
    let maximum = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const urls: string[] = [];
    globalThis.fetch = (async (input) => {
      urls.push(String(input));
      maximum = Math.max(maximum, ++active);
      await gate;
      active--;
      return new Response(JSON.stringify({ content: `<p>${FULL}</p>` }), { status: 200 });
    }) as typeof fetch;

    const posts = Array.from({ length: 6 }, (_, index) => ({
      actor_id: ACTOR,
      // Two posts share a URL; only five distinct fetches should start.
      ap_object_id: `https://remote.example/users/alice/statuses/${index < 2 ? 1 : index + 1}`,
      text: PREVIEW,
    }));
    const done = hydrateRemotePostTexts(posts, env, { maxPosts: 10, budgetMs: 5_000 });
    await tick();
    assert.equal(maximum, 3, 'at most three requests may be in flight');
    release();
    await done;
    assert.equal(urls.length, 5, 'the duplicated object URL is fetched once');
    assert.equal(posts[0].text, FULL);
    assert.equal(posts[1].text, FULL);
  });

  it('keeps the preview on network failures and on blocked URLs', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    const failed = { actor_id: ACTOR, ap_object_id: OBJECT_URL, text: PREVIEW };
    await hydrateRemotePostTexts([failed], env);
    assert.equal(failed.text, PREVIEW);
    assert.equal('remote_text_complete' in failed, false);

    const calls: string[] = [];
    globalThis.fetch = (async (input) => {
      calls.push(String(input));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const blocked = {
      actor_id: ACTOR,
      ap_object_id: 'http://127.0.0.1:8080/private-note',
      text: PREVIEW,
    };
    await hydrateRemotePostTexts([blocked], env);
    assert.deepEqual(calls, [], 'the SSRF guard must reject a private object URL');
    assert.equal(blocked.text, PREVIEW);
  });

  it('is a response-only helper with no database or KV writes', async () => {
    for (const path of [
      'functions/lib/activitypub/remote-note-text.ts',
      'functions/api/feed-enrichment.ts',
      'functions/api/routes/posts/helpers.ts',
    ]) {
      const source = await read(path);
      assert.doesNotMatch(source, /\bkvCacheSet\s*\(/, `${path} must not write to KV`);
    }
    const helper = await read('functions/lib/activitypub/remote-note-text.ts');
    assert.doesNotMatch(helper, /D1Database|KVNamespace|\.prepare\s*\(|\bINSERT\b|\bUPDATE\b/);
  });
});

// --- API responses ---------------------------------------------------------

type AllResult<T> = { results: T[]; success: boolean };
type Statement = ReturnType<TestDatabase['prepare']>;

function wrapStatement(statement: Statement): Statement {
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
    batch: (statements: Statement[]) => database.batch(statements),
    exec: (sql: string) => database.exec(sql),
    close: () => database.close(),
  };
}

const NOW = '2026-01-01T00:00:00.000Z';

function freshDb(): { db: TestDatabase; env: Bindings; kvWrites: string[] } {
  const db = createTestDatabase();
  databases.push(db);
  db.prepare('DELETE FROM posts').run();
  const kvWrites: string[] = [];
  return {
    db,
    env: {
      DB: wrapDb(db) as unknown as Bindings['DB'],
      BASE_URL: 'https://flaxia.app',
      ENVIRONMENT: 'test',
      CACHE: { put: (key: string) => kvWrites.push(key) } as unknown as Bindings['CACHE'],
    } as Bindings,
    kvWrites,
  };
}

function seedRemote(db: TestDatabase, id: string, objectUrl: string): void {
  db.prepare(
    `INSERT INTO posts (id, user_id, username, text, hashtags, status, created_at, actor_id, ap_object_id, visibility)
     VALUES (?, '', 'alice', ?, '[]', 'published', ?, ?, ?, 'public')`,
  )
    .bind(id, PREVIEW, NOW, ACTOR, objectUrl)
    .run();
  db.prepare('INSERT INTO ap_pool_metrics (post_id, instance, score, fetched_at) VALUES (?, ?, ?, ?)')
    .bind(id, 'remote.example', 5, NOW)
    .run();
}

const { default: federatedRoute } = await import('../functions/api/routes/federated.ts');
const { replies: repliesRoute } = await import('../functions/api/routes/posts/replies.ts');
const { social } = await import('../functions/api/routes/users/social.ts');

describe('full text in API responses', () => {
  it('hydrates the federated feed without changing the stored row or KV', async () => {
    const { db, env: bindings, kvWrites } = freshDb();
    seedRemote(db, 'remote-1', OBJECT_URL);
    const calls = noteFetch();
    const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.route('/', federatedRoute);

    const response = await app.request('http://localhost/federated/posts?limit=5', {}, bindings);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { posts: Array<Record<string, unknown>> };
    assert.equal(body.posts[0].text, FULL);
    assert.equal(body.posts[0].remote_text_complete, true);
    assert.deepEqual(
      calls.map((call) => call.url),
      [OBJECT_URL],
    );

    const stored = await db.prepare('SELECT text FROM posts WHERE id = ?').bind('remote-1').first<{ text: string }>();
    assert.equal(stored?.text, PREVIEW, 'the database keeps only the preview');
    const columns = await db.prepare('PRAGMA table_info(posts)').all<{ name: string }>();
    assert.ok(!columns.results.some((column) => column.name.includes('full')), 'no full-text column was added');
    assert.deepEqual(kvWrites, [], 'the full body is never written to KV');
  });

  it('hydrates a remote thread reply but never a local root', async () => {
    const { db, env: bindings } = freshDb();
    db.prepare(
      `INSERT INTO posts (id, user_id, username, text, hashtags, status, created_at, root_id, parent_id, actor_id, ap_object_id, visibility)
       VALUES ('local-root', 'viewer', 'viewer', ?, '[]', 'published', ?, 'local-root', NULL, NULL, NULL, 'public')`,
    )
      .bind('local root body', NOW)
      .run();
    seedRemote(db, 'remote-reply', OBJECT_URL);
    db.prepare("UPDATE posts SET root_id = 'local-root', parent_id = 'local-root' WHERE id = 'remote-reply'").run();
    const calls = noteFetch();
    const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.route('/', repliesRoute);

    const response = await app.request('http://localhost/posts/local-root/thread', {}, bindings);
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      root: Record<string, unknown>;
      replies: Array<Record<string, unknown>>;
    };
    assert.deepEqual(
      calls.map((call) => call.url),
      [OBJECT_URL],
      'a local root must not trigger a fetch',
    );
    assert.equal(body.root.text, 'local root body');
    assert.equal('remote_text_complete' in body.root, false);
    assert.equal(body.replies[0].text, FULL);
    assert.equal(body.replies[0].remote_text_complete, true);

    // The background embed must use the preview captured before hydration.
    await tick();
    await tick();
    const pending = await db.prepare('SELECT text FROM pending_embeddings').all<{ text: string }>();
    for (const row of pending.results ?? [])
      assert.doesNotMatch(row.text, /い{120}/, 'only the stored preview is queued');
  });

  it('hydrates remote profile posts and keeps the preview when the fetch fails', async () => {
    const { db, env: bindings } = freshDb();
    seedRemote(db, 'remote-1', OBJECT_URL);
    db.prepare(
      `INSERT INTO ap_actors (actor_url, preferred_username, display_name, domain, inbox_url)
       VALUES (?, 'alice', 'Alice', 'remote.example', ?)`,
    )
      .bind(ACTOR, `${ACTOR}/inbox`)
      .run();
    const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.route('/', social);

    const calls = noteFetch();
    const ok = await app.request('http://localhost/remote/actors/remote.example/alice', {}, bindings);
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { posts: Array<Record<string, unknown>> };
    assert.equal(body.posts[0].text, FULL);
    assert.equal(body.posts[0].remote_text_complete, true);
    assert.deepEqual(
      calls.map((call) => call.url),
      [OBJECT_URL],
    );

    globalThis.fetch = (async () => {
      throw new TypeError('offline');
    }) as typeof fetch;
    const failed = await app.request('http://localhost/remote/actors/remote.example/alice', {}, bindings);
    const failedBody = (await failed.json()) as { posts: Array<Record<string, unknown>> };
    assert.equal(failedBody.posts[0].text, PREVIEW);
    assert.equal('remote_text_complete' in failedBody.posts[0], false);
  });

  it('leaves local-only feed and search responses untouched', async () => {
    const { db, env: bindings } = freshDb();
    const { feed } = await import('../functions/api/routes/posts/feed.ts');
    db.prepare(
      `INSERT INTO posts (id, user_id, username, text, hashtags, status, created_at, visibility)
       VALUES ('local-1', 'viewer', 'viewer', ?, '[]', 'published', ?, 'public')`,
    )
      .bind('local only', NOW)
      .run();
    const calls = noteFetch();
    const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.route('/', feed);
    const response = await app.request('http://localhost/posts?limit=5', {}, bindings);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { posts: Array<Record<string, unknown>> };
    assert.equal(body.posts[0].text, 'local only');
    assert.deepEqual(calls, []);
  });
});
