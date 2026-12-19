import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, beforeEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Bindings, Variables } from '../functions/api/types.ts';
import type { User } from '../functions/lib/auth.ts';
import { formatMediaTime, normalizeMediaAnchor } from '../shared/media-anchors.ts';
import { createTestDatabase, type TestDatabase } from './helpers/d1.ts';

// Route modules use extensionless imports for the Worker bundler; Node needs
// the same resolver shim the other behavioural API suites use.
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

const { replies } = await import('../functions/api/routes/posts/replies.ts');
const { thread } = await import('../functions/api/routes/posts/thread.ts');

type AppEnv = { Bindings: Bindings; Variables: Variables };
type TestStatement = ReturnType<TestDatabase['prepare']>;

// The shared adapter's all() has no success flag, while real handlers inspect
// it exactly like D1 (same wrapper as post-visibility / quote-notification).
function wrapStatement(statement: TestStatement): TestStatement {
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
    batch: (statements: TestStatement[]) => database.batch(statements),
    exec: (sql: string) => database.exec(sql),
    close: () => database.close(),
  };
}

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

const VIDEO_POST_ID = 'video-post';
const VIDEO_KEY = 'video/video-post/1.mp4';
const LEGACY_VIDEO_POST_ID = 'legacy-video-post';
const LEGACY_VIDEO_KEY = 'video/legacy/1.mp4';
const PRIVATE_VIDEO_POST_ID = 'private-video-post';
const PRIVATE_VIDEO_KEY = 'video/private-video-post/1.mp4';

const databases: TestDatabase[] = [];
let db: TestDatabase;
let replyCounter = 0;

function insertPost(options: {
  id: string;
  author: User;
  text: string;
  visibility?: string;
  gifKey?: string | null;
}): void {
  db.prepare(
    `INSERT INTO posts (id, user_id, username, text, hashtags, mentions, gif_key, status, visibility, created_at)
     VALUES (?, ?, ?, ?, '[]', '[]', ?, 'published', ?, ?)`,
  )
    .bind(
      options.id,
      options.author.id,
      options.author.username,
      options.text,
      options.gifKey ?? null,
      options.visibility ?? 'public',
      NOW,
    )
    .run();
}

function attachVideo(postId: string, key: string): void {
  db.prepare('INSERT INTO post_attachments (post_id, r2_key, kind, position) VALUES (?, ?, ?, ?)')
    .bind(postId, key, 'video', 0)
    .run();
}

beforeEach(() => {
  db = createTestDatabase();
  databases.push(db);
  db.prepare('DELETE FROM posts').run();
  for (const user of [ALICE, BOB, CAROL]) {
    db.prepare(
      `INSERT INTO users (id, email, password_hash, username, display_name, bio, created_at)
       VALUES (?, ?, '', ?, ?, '', ?)`,
    )
      .bind(user.id, user.email, user.username, user.display_name, NOW)
      .run();
  }
  insertPost({ id: VIDEO_POST_ID, author: ALICE, text: 'a video post' });
  attachVideo(VIDEO_POST_ID, VIDEO_KEY);
  insertPost({ id: LEGACY_VIDEO_POST_ID, author: ALICE, text: 'legacy video', gifKey: LEGACY_VIDEO_KEY });
  insertPost({ id: PRIVATE_VIDEO_POST_ID, author: ALICE, text: 'private video', visibility: 'private' });
  attachVideo(PRIVATE_VIDEO_POST_ID, PRIVATE_VIDEO_KEY);
  replyCounter = 0;
});

after(() => {
  for (const database of databases) database.close();
});

function envFor(): Bindings {
  const notificationStream = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async () => new Response(null, { status: 204 }),
    }),
  };
  return {
    DB: wrapDb(db) as unknown as Bindings['DB'],
    BASE_URL: 'http://localhost',
    NOTIFICATION_STREAM: notificationStream,
  } as unknown as Bindings;
}

function appFor(viewer: User | null): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('user', viewer);
    await next();
  });
  app.route('/', replies);
  app.route('/', thread);
  return app;
}

async function flushBackground(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function commitReply(options: {
  parentId?: string;
  viewer?: User | null;
  text?: string;
  media?: unknown;
  replyId?: string;
}): Promise<{ status: number; reply?: Record<string, unknown>; body: string }> {
  const replyId = options.replyId ?? `reply-${++replyCounter}`;
  const response = await appFor(options.viewer === undefined ? BOB : options.viewer).request(
    `http://localhost/posts/${options.parentId ?? VIDEO_POST_ID}/replies/commit`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        replyId,
        text: options.text ?? `comment ${replyId}`,
        hashtags: [],
        media: options.media,
      }),
    },
    envFor(),
  );
  const body = await response.text();
  await flushBackground();
  const parsed = body ? (JSON.parse(body) as { reply?: Record<string, unknown> }) : {};
  return { status: response.status, reply: parsed.reply, body };
}

async function listComments(options: {
  parentId?: string;
  key?: string;
  after?: string;
  viewer?: User | null;
}): Promise<{ status: number; comments: Array<Record<string, unknown>>; cursor: string | null }> {
  const params = new URLSearchParams();
  if (options.key) params.set('key', options.key);
  if (options.after) params.set('after', options.after);
  const response = await appFor(options.viewer === undefined ? BOB : options.viewer).request(
    `http://localhost/posts/${options.parentId ?? VIDEO_POST_ID}/media-comments?${params.toString()}`,
    {},
    envFor(),
  );
  const data = response.ok
    ? ((await response.json()) as { comments: Array<Record<string, unknown>>; cursor: string | null })
    : { comments: [], cursor: null };
  return { status: response.status, ...data };
}

describe('media anchor validation', () => {
  it('normalizes a valid anchor and fills defaults', () => {
    const result = normalizeMediaAnchor({ attachmentKey: VIDEO_KEY, timeMs: 61_500 });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.anchor, {
      attachmentKey: VIDEO_KEY,
      timeMs: 61_500,
      position: 'danmaku',
      color: null,
    });
  });

  it('accepts explicit position and color', () => {
    const result = normalizeMediaAnchor({ attachmentKey: VIDEO_KEY, timeMs: 0, position: 'top', color: 'red' });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.anchor.position, 'top');
    assert.equal(result.anchor.color, 'red');
  });

  it('rejects malformed anchors', () => {
    for (const value of [
      null,
      'x',
      {},
      { attachmentKey: '', timeMs: 0 },
      { attachmentKey: 'a\u0000b', timeMs: 0 },
      { attachmentKey: VIDEO_KEY, timeMs: -1 },
      { attachmentKey: VIDEO_KEY, timeMs: 1.5 },
      { attachmentKey: VIDEO_KEY, timeMs: 4 * 60 * 60 * 1000 },
      { attachmentKey: VIDEO_KEY, timeMs: 0, position: 'sideways' },
      { attachmentKey: VIDEO_KEY, timeMs: 0, color: 'chartreuse' },
    ]) {
      assert.equal(normalizeMediaAnchor(value).ok, false, `${JSON.stringify(value)} should be rejected`);
    }
  });

  it('formats media time', () => {
    assert.equal(formatMediaTime(0), '0:00');
    assert.equal(formatMediaTime(63_000), '1:03');
    assert.equal(formatMediaTime(3_723_000), '1:02:03');
  });
});

describe('timed comments as replies', () => {
  it('stores the anchor on an ordinary reply and returns it', async () => {
    const result = await commitReply({
      media: { attachmentKey: VIDEO_KEY, timeMs: 12_340, position: 'bottom', color: 'blue' },
    });
    assert.equal(result.status, 200, result.body);
    assert.deepEqual(result.reply?.media_anchor, {
      attachmentKey: VIDEO_KEY,
      timeMs: 12_340,
      position: 'bottom',
      color: 'blue',
    });

    const row = await db
      .prepare('SELECT attachment_key, time_ms, position, color FROM post_media_anchors WHERE post_id = ?')
      .bind(result.reply?.id)
      .first<{ attachment_key: string; time_ms: number; position: string; color: string }>();
    assert.deepEqual({ ...row }, { attachment_key: VIDEO_KEY, time_ms: 12_340, position: 'bottom', color: 'blue' });
  });

  it('accepts a legacy single-media video key', async () => {
    const result = await commitReply({
      parentId: LEGACY_VIDEO_POST_ID,
      media: { attachmentKey: LEGACY_VIDEO_KEY, timeMs: 1000 },
    });
    assert.equal(result.status, 200, result.body);
  });

  it('rejects an anchor that is not a video of the parent', async () => {
    const notAVideo = await commitReply({
      media: { attachmentKey: 'images/other.png', timeMs: 1000 },
    });
    assert.equal(notAVideo.status, 422);

    const privateKeyOnPublicPost = await commitReply({
      media: { attachmentKey: PRIVATE_VIDEO_KEY, timeMs: 1000 },
    });
    assert.equal(privateKeyOnPublicPost.status, 422);
  });

  it('rejects invalid anchor fields before creating a reply', async () => {
    const result = await commitReply({ media: { attachmentKey: VIDEO_KEY, timeMs: -5 } });
    assert.equal(result.status, 422);
    const count = await db
      .prepare('SELECT COUNT(*) AS n FROM posts WHERE parent_id = ?')
      .bind(VIDEO_POST_ID)
      .first<{ n: number }>();
    assert.equal(count?.n, 0);
  });

  it('lists anchored replies for one video, newest page first', async () => {
    await commitReply({ media: { attachmentKey: VIDEO_KEY, timeMs: 5000 }, text: 'first' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await commitReply({ media: { attachmentKey: VIDEO_KEY, timeMs: 1000 }, text: 'second' });
    await commitReply({ text: 'plain reply without anchor' });

    const { status, comments, cursor } = await listComments({ key: VIDEO_KEY });
    assert.equal(status, 200);
    assert.deepEqual(
      comments.map((comment) => comment.text),
      ['first', 'second'],
      'only anchored replies, chronological by creation',
    );
    assert.equal(typeof cursor, 'string');

    const otherKey = await listComments({ key: 'video/other/1.mp4' });
    assert.deepEqual(otherKey.comments, []);
  });

  it('returns only rows after the cursor', async () => {
    await commitReply({ media: { attachmentKey: VIDEO_KEY, timeMs: 5000 }, text: 'old' });
    const initial = await listComments({ key: VIDEO_KEY });
    assert.equal(initial.comments.length, 1);
    assert.ok(initial.cursor);

    await new Promise((resolve) => setTimeout(resolve, 5));
    await commitReply({ media: { attachmentKey: VIDEO_KEY, timeMs: 6000 }, text: 'new' });

    const page = await listComments({ key: VIDEO_KEY, after: initial.cursor ?? '' });
    assert.deepEqual(
      page.comments.map((comment) => comment.text),
      ['new'],
    );
  });

  it('enforces the parent visibility rule', async () => {
    const own = await commitReply({
      media: { attachmentKey: PRIVATE_VIDEO_KEY, timeMs: 1000 },
      parentId: PRIVATE_VIDEO_POST_ID,
      viewer: ALICE,
    });
    assert.equal(own.status, 200, own.body);

    const stranger = await listComments({ parentId: PRIVATE_VIDEO_POST_ID, key: PRIVATE_VIDEO_KEY, viewer: CAROL });
    assert.equal(stranger.status, 404);

    const owner = await listComments({ parentId: PRIVATE_VIDEO_POST_ID, key: PRIVATE_VIDEO_KEY, viewer: ALICE });
    assert.equal(owner.status, 200);
    assert.equal(owner.comments.length, 1);
  });

  it('excludes hidden replies', async () => {
    const result = await commitReply({ media: { attachmentKey: VIDEO_KEY, timeMs: 1000 } });
    await db.prepare('UPDATE posts SET hidden = 1 WHERE id = ?').bind(result.reply?.id).run();
    const page = await listComments({ key: VIDEO_KEY });
    assert.deepEqual(page.comments, []);
  });

  it('attaches the anchor to thread replies', async () => {
    const result = await commitReply({ media: { attachmentKey: VIDEO_KEY, timeMs: 7000 } });
    const response = await appFor(ALICE).request(`http://localhost/posts/${VIDEO_POST_ID}/thread`, {}, envFor());
    assert.equal(response.status, 200);
    const data = (await response.json()) as { replies: Array<Record<string, unknown>> };
    const reply = data.replies.find((item) => item.id === result.reply?.id);
    assert.deepEqual(reply?.media_anchor, {
      attachmentKey: VIDEO_KEY,
      timeMs: 7000,
      position: 'danmaku',
      color: null,
    });
  });

  it('cascades the anchor when the reply is deleted', async () => {
    const result = await commitReply({ media: { attachmentKey: VIDEO_KEY, timeMs: 1000 } });
    await db.prepare('DELETE FROM posts WHERE id = ?').bind(result.reply?.id).run();
    const row = await db
      .prepare('SELECT COUNT(*) AS n FROM post_media_anchors WHERE post_id = ?')
      .bind(result.reply?.id)
      .first<{ n: number }>();
    assert.equal(row?.n, 0);
  });
});
