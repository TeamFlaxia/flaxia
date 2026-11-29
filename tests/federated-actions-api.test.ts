// Server-side reply/boost actions for federated posts: activity shape, inbox
// resolution, idempotence, blocks and authentication.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { afterEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Bindings, Variables } from '../functions/api/types.ts';
import type { User } from '../functions/lib/auth.ts';
import { createTestDatabase, seedLocalUser, type TestDatabase } from './helpers/d1.ts';

register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  try { return await nextResolve(specifier, context); }
  catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.') && !/\\.[a-z]+$/i.test(specifier)) {
      return nextResolve(specifier + '.ts', context);
    }
    throw error;
  }
}
`),
);

const { default: federatedActions } = await import('../functions/api/routes/federated-actions.ts');

const BASE = 'https://flaxia.app';
const REMOTE = 'https://remote.example';
const REMOTE_ACTOR = `${REMOTE}/users/alice`;
const REMOTE_NOTE = `${REMOTE}/notes/1`;
const POST_ID = 'remote-post-1';
const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';

type AppEnv = { Bindings: Bindings; Variables: Variables };
interface Delivery {
  inboxUrl: string;
  activity: Record<string, unknown>;
  senderUsername: string;
}

const VIEWER: User = {
  id: 'local-1',
  email: 'alice@test.com',
  username: 'alice',
  display_name: 'Alice',
  bio: '',
  created_at: '2026-01-01T00:00:00.000Z',
};

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function appFor(viewer: User | null): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    if (viewer) c.set('user', viewer);
    await next();
  });
  app.route('/', federatedActions);
  return app;
}

function envFor(db: TestDatabase, deliveries: Delivery[]): Bindings {
  return {
    DB: db as unknown as Bindings['DB'],
    BASE_URL: BASE,
    AP_DELIVERY_QUEUE: {
      async send(message: Delivery) {
        deliveries.push(message);
      },
    } as unknown as Bindings['AP_DELIVERY_QUEUE'],
  } as Bindings;
}

/** Hono's executionCtx keeps waitUntil tasks observable to the test. */
async function request(
  app: Hono<AppEnv>,
  path: string,
  method: 'POST' | 'DELETE',
  env: Bindings,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const pending: Promise<unknown>[] = [];
  const executionCtx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) } as ExecutionContext;
  const response = await app.request(
    path,
    {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    },
    env,
    executionCtx,
  );
  await Promise.all(pending);
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

async function seedDb(overrides: Record<string, unknown> = {}): Promise<TestDatabase> {
  const db = createTestDatabase();
  await seedLocalUser(db, { id: VIEWER.id, username: VIEWER.username, displayName: VIEWER.display_name });
  await db
    .prepare(
      `INSERT INTO posts (id, user_id, username, text, status, visibility, actor_id, ap_object_id, reply_count, reload_count, created_at)
       VALUES (?, 'remote-owner', 'alice@remote.example', 'remote original', 'published', 'public', ?, ?, 0, 0, ?)`,
    )
    .bind(POST_ID, REMOTE_ACTOR, REMOTE_NOTE, '2026-01-01T00:00:00.000Z')
    .run();
  for (const [column, value] of Object.entries(overrides)) {
    await db.prepare(`UPDATE posts SET ${column} = ? WHERE id = ?`).bind(value, POST_ID).run();
  }
  return db;
}

async function seedInbox(db: TestDatabase, inbox = `${REMOTE_ACTOR}/inbox`): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ap_actors (actor_url, inbox_url, preferred_username, domain, fetched_at)
       VALUES (?, ?, 'alice', 'remote.example', ?)
       ON CONFLICT(actor_url) DO UPDATE SET inbox_url = excluded.inbox_url`,
    )
    .bind(REMOTE_ACTOR, inbox, '2026-01-01T00:00:00.000Z')
    .run();
}

describe('federated reply composer client', () => {
  it('posts the reply to the federated endpoint with a client id', async () => {
    const { submitFederatedReply } = await import('../src/lib/composer/reply-submit.ts');
    let url = '';
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      url = String(input);
      body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ post: { id: 'client-reply' } }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const post = await submitFederatedReply(
      { postId: 'remote-1', actorUrl: 'https://remote.example/alice', handle: '@alice@remote.example' },
      '@alice@remote.example hello',
      'unlisted',
    );
    assert.deepEqual(post, { id: 'client-reply' });
    assert.equal(url, '/api/federated/posts/remote-1/reply');
    assert.equal(body.text, '@alice@remote.example hello');
    assert.equal(body.visibility, 'unlisted');
    assert.ok(typeof body.postId === 'string' && body.postId.length > 0);
  });
});

describe('federated reply endpoint', () => {
  it('creates a signed Create with inReplyTo and delivers it to the remote inbox', async () => {
    const db = await seedDb();
    await seedInbox(db);
    const deliveries: Delivery[] = [];
    try {
      const res = await request(appFor(VIEWER), `/federated/posts/${POST_ID}/reply`, 'POST', envFor(db, deliveries), {
        text: '返信です',
        postId: 'local-reply-1',
        visibility: 'public',
      });
      assert.equal(res.status, 201);
      assert.equal(res.json.created, true);
      const post = await db
        .prepare('SELECT parent_id, root_id, visibility FROM posts WHERE id = ?')
        .bind('local-reply-1')
        .first<{ parent_id: string; root_id: string; visibility: string }>();
      assert.equal(post?.parent_id, POST_ID);
      assert.equal(post?.root_id, POST_ID);
      assert.equal(post?.visibility, 'public');
      const activity = deliveries[0]?.activity;
      assert.equal(activity?.type, 'Create');
      assert.equal(activity?.actor, `${BASE}/api/actors/alice`);
      const note = activity?.object as Record<string, unknown>;
      const to = (activity?.to ?? []) as string[];
      assert.equal(note.inReplyTo, REMOTE_NOTE);
      assert.ok((note.content as string).includes('返信です'));
      assert.ok((note.tag as Array<{ href: string }>).some((tag) => tag.href === REMOTE_ACTOR));
      assert.ok(to.includes(REMOTE_ACTOR));
      assert.equal(deliveries[0]?.inboxUrl, `${REMOTE_ACTOR}/inbox`);
      const parent = await db
        .prepare('SELECT reply_count FROM posts WHERE id = ?')
        .bind(POST_ID)
        .first<{ reply_count: number }>();
      assert.equal(parent?.reply_count, 1);
    } finally {
      db.close();
    }
  });

  it('is idempotent for a repeated client post id', async () => {
    const db = await seedDb();
    await seedInbox(db);
    const deliveries: Delivery[] = [];
    const env = envFor(db, deliveries);
    try {
      const first = await request(appFor(VIEWER), `/federated/posts/${POST_ID}/reply`, 'POST', env, {
        text: 'hello',
        postId: 'local-reply-2',
      });
      const second = await request(appFor(VIEWER), `/federated/posts/${POST_ID}/reply`, 'POST', env, {
        text: 'hello',
        postId: 'local-reply-2',
      });
      assert.equal(first.status, 201);
      assert.equal(second.json.created, false);
      assert.equal(deliveries.length, 1, 'the repeated reply produces no second delivery');
      const count = await db
        .prepare('SELECT COUNT(*) AS count FROM posts WHERE id = ?')
        .bind('local-reply-2')
        .first<{ count: number }>();
      assert.equal(count?.count, 1);
    } finally {
      db.close();
    }
  });

  it('rejects a post id owned by another user', async () => {
    const db = await seedDb();
    await seedInbox(db);
    await db
      .prepare(`INSERT INTO posts (id, user_id, username, text, status, created_at)
                VALUES ('other-reply', 'someone-else', 'bob', 'mine', 'published', ?)`)
      .bind('2026-01-01T00:00:00.000Z')
      .run();
    try {
      const res = await request(appFor(VIEWER), `/federated/posts/${POST_ID}/reply`, 'POST', envFor(db, []), {
        text: 'hi',
        postId: 'other-reply',
      });
      assert.equal(res.status, 403);
    } finally {
      db.close();
    }
  });
});

describe('federated boost endpoint', () => {
  it('sends a signed Announce for the remote object and records one share', async () => {
    const db = await seedDb();
    await seedInbox(db);
    const deliveries: Delivery[] = [];
    const env = envFor(db, deliveries);
    try {
      const first = await request(appFor(VIEWER), `/federated/posts/${POST_ID}/boost`, 'POST', env);
      assert.equal(first.status, 201);
      const second = await request(appFor(VIEWER), `/federated/posts/${POST_ID}/boost`, 'POST', env);
      assert.equal(second.json.created, false);
      const shares = await db
        .prepare('SELECT COUNT(*) AS count FROM shares WHERE post_id = ?')
        .bind(POST_ID)
        .first<{ count: number }>();
      assert.equal(shares?.count, 1);
      assert.equal(deliveries.length, 1, 'the repeated boost produces no second delivery');
      const announce = deliveries.find((d) => d.activity.type === 'Announce')?.activity;
      const announceTo = (announce?.to ?? []) as string[];
      assert.equal(announce?.object, REMOTE_NOTE);
      assert.equal(announce?.actor, `${BASE}/api/actors/alice`);
      assert.ok(announceTo.includes(REMOTE_ACTOR));
      assert.ok(announceTo.includes(PUBLIC));

      const undo = await request(appFor(VIEWER), `/federated/posts/${POST_ID}/boost`, 'DELETE', env);
      assert.equal(undo.json.boosted, false);
      const undoneObject = (deliveries.find((d) => d.activity.type === 'Undo')?.activity.object ?? {}) as Record<
        string,
        unknown
      >;
      assert.equal(undoneObject.type, 'Announce');
      const after = await db
        .prepare('SELECT COUNT(*) AS count FROM shares WHERE post_id = ?')
        .bind(POST_ID)
        .first<{ count: number }>();
      assert.equal(after?.count, 0);
      const again = await request(appFor(VIEWER), `/federated/posts/${POST_ID}/boost`, 'DELETE', env);
      assert.equal(again.status, 200);
      assert.equal(again.json.created, false);
    } finally {
      db.close();
    }
  });

  it('resolves the shared inbox from the remote actor document when uncached', async () => {
    const db = await seedDb();
    const sharedInbox = `${REMOTE}/inbox`;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      assert.equal(String(input), REMOTE_ACTOR);
      return new Response(
        JSON.stringify({ id: REMOTE_ACTOR, inbox: `${REMOTE_ACTOR}/inbox`, endpoints: { sharedInbox } }),
        { status: 200, headers: { 'Content-Type': 'application/activity+json' } },
      );
    }) as typeof fetch;
    const deliveries: Delivery[] = [];
    try {
      const res = await request(appFor(VIEWER), `/federated/posts/${POST_ID}/boost`, 'POST', envFor(db, deliveries));
      assert.equal(res.status, 201);
      assert.equal(deliveries[0]?.inboxUrl, sharedInbox);
    } finally {
      db.close();
    }
  });

  it('blocks remote actors the viewer blocked and requires authentication', async () => {
    const db = await seedDb();
    await seedInbox(db);
    await db
      .prepare('INSERT INTO ap_blocks (local_user_id, actor_url, created_at) VALUES (?, ?, ?)')
      .bind(VIEWER.id, REMOTE_ACTOR, '2026-01-01T00:00:00.000Z')
      .run();
    const deliveries: Delivery[] = [];
    try {
      assert.equal(
        (await request(appFor(VIEWER), `/federated/posts/${POST_ID}/boost`, 'POST', envFor(db, deliveries))).status,
        404,
      );
      assert.equal(
        (
          await request(appFor(VIEWER), `/federated/posts/${POST_ID}/reply`, 'POST', envFor(db, deliveries), {
            text: 'blocked',
          })
        ).status,
        404,
      );
      assert.equal(deliveries.length, 0);
      assert.equal(
        (await request(appFor(null), `/federated/posts/${POST_ID}/boost`, 'POST', envFor(db, deliveries))).status,
        401,
      );
      assert.equal(
        (
          await request(appFor(null), `/federated/posts/${POST_ID}/reply`, 'POST', envFor(db, deliveries), {
            text: 'unauthorized',
          })
        ).status,
        401,
      );
    } finally {
      db.close();
    }
  });

  it('does not act on local, hidden or restricted posts', async () => {
    const db = await seedDb();
    await seedInbox(db);
    const deliveries: Delivery[] = [];
    try {
      await db.prepare('UPDATE posts SET actor_id = NULL, ap_object_id = NULL WHERE id = ?').bind(POST_ID).run();
      assert.equal(
        (await request(appFor(VIEWER), `/federated/posts/${POST_ID}/boost`, 'POST', envFor(db, deliveries))).status,
        404,
      );
      await db
        .prepare('UPDATE posts SET actor_id = ?, ap_object_id = ?, hidden = 1 WHERE id = ?')
        .bind(REMOTE_ACTOR, REMOTE_NOTE, POST_ID)
        .run();
      assert.equal(
        (await request(appFor(VIEWER), `/federated/posts/${POST_ID}/boost`, 'POST', envFor(db, deliveries))).status,
        404,
      );
      assert.equal(deliveries.length, 0);
    } finally {
      db.close();
    }
  });
});
