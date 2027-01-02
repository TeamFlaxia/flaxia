import assert from 'node:assert/strict';
import { register } from 'node:module';
import { beforeEach, describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Bindings, Variables } from '../functions/api/types.ts';
import type { User } from '../functions/lib/auth.ts';
import { createTestDatabase, seedLocalUser } from './helpers/d1.ts';
import { BASE_URL, resetDb, seedUserAndLogin } from './helpers/setup.ts';

// Route modules use extensionless relative imports for the Worker bundler;
// Node needs the same resolver shim the other behavioural suites use.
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

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function updateProfileImages(cookie: string, files: { avatar?: Buffer; header?: Buffer }): Promise<void> {
  const form = new FormData();
  if (files.avatar) form.append('avatar', new Blob([files.avatar], { type: 'image/png' }), 'avatar.png');
  if (files.header) form.append('header', new Blob([files.header], { type: 'image/png' }), 'header.png');
  const res = await fetch(`${BASE_URL}/api/users/me`, {
    method: 'PATCH',
    headers: { Cookie: cookie },
    body: form,
  });
  assert.equal(res.status, 200, `profile update failed: ${await res.clone().text()}`);
}

async function getUserProfile(username: string): Promise<{ avatar_key: string | null; header_key: string | null }> {
  const res = await fetch(`${BASE_URL}/api/users/${encodeURIComponent(username)}`);
  assert.equal(res.status, 200, `profile fetch failed: ${await res.clone().text()}`);
  const data = (await res.json()) as {
    user: { avatar_key: string | null; header_key: string | null };
  };
  return data.user;
}

async function fetchImageBytes(key: string): Promise<Buffer> {
  const res = await fetch(`${BASE_URL}/api/images/${key}`);
  assert.equal(res.status, 200, `image fetch failed for ${key}: ${await res.clone().text()}`);
  return Buffer.from(await res.arrayBuffer());
}

async function putUpload(cookie: string, key: string, bytes: Buffer): Promise<Response> {
  return fetch(`${BASE_URL}/api/upload/${key}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/png', Cookie: cookie },
    body: bytes,
  });
}

async function commitJson(cookie: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${BASE_URL}/api/posts/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
}

async function createCommittedPost(cookie: string, text: string, extra: Record<string, unknown> = {}): Promise<string> {
  const postId = crypto.randomUUID();
  const res = await commitJson(cookie, { postId, text, ...extra });
  assert.equal(res.status, 200, `post commit failed: ${await res.clone().text()}`);
  return postId;
}

describe('upload ownership (server enforcement)', () => {
  beforeEach(resetDb);

  it('rejects overwriting another user’s avatar/header keys and non-post prefixes', async () => {
    const victim = await seedUserAndLogin('victim-profile');
    const attacker = await seedUserAndLogin('attacker-upload');

    // Unique trailing bytes per run keep the content-hash R2 keys distinct
    // from any residue left by earlier runs against the persistent local R2.
    const victimImage = Buffer.concat([PNG, Buffer.from(`victim-${crypto.randomUUID()}`)]);
    const attackerImage = Buffer.concat([PNG, Buffer.from(`attacker-${crypto.randomUUID()}`)]);
    await updateProfileImages(victim.cookie, { avatar: victimImage, header: victimImage });
    const profile = await getUserProfile(victim.username);
    assert.ok(profile.avatar_key?.startsWith('avatar/'), 'victim must have an avatar key');
    assert.ok(profile.header_key?.startsWith('header/'), 'victim must have a header key');
    const avatarKey = profile.avatar_key!;
    const headerKey = profile.header_key!;

    const beforeAvatar = await fetchImageBytes(avatarKey);
    const beforeHeader = await fetchImageBytes(headerKey);
    assert.deepEqual(beforeAvatar, victimImage);
    assert.deepEqual(beforeHeader, victimImage);

    // Without a matching post id, the fallback already rejects.
    for (const key of [avatarKey, headerKey]) {
      const res = await putUpload(attacker.cookie, key, attackerImage);
      assert.ok(res.status >= 400 && res.status < 500, `expected 4xx without matching post, got ${res.status}`);
    }

    // With a post id equal to the victim's content hash, the old fallback
    // treated the attacker as the post owner and overwrote the R2 object.
    const hashes = new Set([avatarKey.split('/')[1], headerKey.split('/')[1]]);
    for (const hash of hashes) {
      const postRes = await commitJson(attacker.cookie, { postId: hash, text: 'matching post id' });
      assert.equal(postRes.status, 200, `matching post creation failed: ${await postRes.clone().text()}`);
    }

    for (const key of [avatarKey, headerKey]) {
      const res = await putUpload(attacker.cookie, key, attackerImage);
      assert.ok(res.status >= 400 && res.status < 500, `expected 4xx with matching post, got ${res.status}`);
    }

    assert.deepEqual(await fetchImageBytes(avatarKey), beforeAvatar, 'avatar object must be unchanged');
    assert.deepEqual(await fetchImageBytes(headerKey), beforeHeader, 'header object must be unchanged');

    // Unknown/non-post prefixes are never writable even with an owned post id.
    const unknownKey = `unknown/${avatarKey.split('/')[1]}`;
    const unknownRes = await putUpload(attacker.cookie, unknownKey, PNG);
    assert.ok(unknownRes.status >= 400 && unknownRes.status < 500, `expected 4xx, got ${unknownRes.status}`);
  });

  it('still accepts a legitimate own-post media upload', async () => {
    const { cookie } = await seedUserAndLogin('legit-upload');
    const prepare = await fetch(`${BASE_URL}/api/posts/prepare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ filename: 'pic.png', contentType: 'image/png' }),
    });
    assert.equal(prepare.status, 200, `prepare failed: ${await prepare.clone().text()}`);
    const data = (await prepare.json()) as { postId: string; gifKey: string };

    const upload = await putUpload(cookie, data.gifKey, PNG);
    assert.equal(upload.status, 200, `legitimate upload failed: ${await upload.clone().text()}`);

    const commit = await commitJson(cookie, {
      postId: data.postId,
      gifKey: data.gifKey,
      text: 'legitimate media post',
    });
    assert.equal(commit.status, 200, `legitimate commit failed: ${await commit.clone().text()}`);
  });
});

describe('commit upsert cannot rewrite existing rows (server enforcement)', () => {
  beforeEach(resetDb);

  it('refuses to publish an inherited private reply via /posts/commit', async () => {
    const { cookie } = await seedUserAndLogin('reply-owner');
    const parentId = await createCommittedPost(cookie, 'private parent', { visibility: 'private' });
    const replyId = crypto.randomUUID();

    const reply = await fetch(`${BASE_URL}/api/posts/${parentId}/replies/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ replyId, text: 'private reply', hashtags: [] }),
    });
    assert.equal(reply.status, 200, `reply creation failed: ${await reply.clone().text()}`);

    const attack = await commitJson(cookie, { postId: replyId, text: 'leaked reply', visibility: 'public' });
    assert.ok(attack.status >= 400 && attack.status < 500, `expected 4xx, got ${attack.status}`);

    const anonymous = await fetch(`${BASE_URL}/api/posts/${replyId}`);
    assert.equal(anonymous.status, 404, 'private reply must stay invisible anonymously');
  });

  it('refuses to rewrite an own published or scheduled post', async () => {
    const { cookie } = await seedUserAndLogin('published-owner');
    const publishedId = await createCommittedPost(cookie, 'original text');

    const overwrite = await commitJson(cookie, { postId: publishedId, text: 'rewritten text' });
    assert.ok(overwrite.status >= 400 && overwrite.status < 500, `expected 4xx, got ${overwrite.status}`);

    const detail = await fetch(`${BASE_URL}/api/posts/${publishedId}`);
    assert.equal(detail.status, 200);
    const body = (await detail.json()) as { text?: string; post?: { text?: string } };
    assert.equal(body.post?.text ?? body.text, 'original text');

    const scheduledId = crypto.randomUUID();
    const scheduledAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const scheduled = await commitJson(cookie, { postId: scheduledId, text: 'scheduled text', scheduledAt });
    assert.equal(scheduled.status, 200, `scheduled commit failed: ${await scheduled.clone().text()}`);

    const scheduledOverwrite = await commitJson(cookie, { postId: scheduledId, text: 'changed scheduled text' });
    assert.ok(
      scheduledOverwrite.status >= 400 && scheduledOverwrite.status < 500,
      `expected 4xx for scheduled overwrite, got ${scheduledOverwrite.status}`,
    );
  });
});

describe('quote target visibility (server enforcement)', () => {
  beforeEach(resetDb);

  it('rejects quoting an unreadable private post and allows the author to quote it', async () => {
    const alice = await seedUserAndLogin('quote-author');
    const bob = await seedUserAndLogin('quote-stranger');
    const privateId = await createCommittedPost(alice.cookie, 'alice private post', { visibility: 'private' });

    const strangerQuote = await commitJson(bob.cookie, {
      postId: crypto.randomUUID(),
      text: 'trying to quote',
      quotedPostId: privateId,
    });
    assert.equal(strangerQuote.status, 404);

    const ownQuote = await commitJson(alice.cookie, {
      postId: crypto.randomUUID(),
      text: 'quoting my own private post',
      quotedPostId: privateId,
    });
    assert.equal(ownQuote.status, 200, `own private quote failed: ${await ownQuote.clone().text()}`);
  });
});

// ── Federated reply entitlement checks (in-process route test) ──────────────

const REMOTE_ACTOR = 'https://remote.example/users/alice';
const REMOTE_NOTE = 'https://remote.example/notes/1';
const REMOTE_POST_ID = 'remote-post-1';
const VIEWER: User = {
  id: 'local-1',
  email: 'alice@test.com',
  username: 'alice',
  display_name: 'Alice',
  bio: '',
  created_at: '2026-01-01T00:00:00.000Z',
};

type AppEnv = { Bindings: Bindings; Variables: Variables };

function federatedApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('user', VIEWER);
    await next();
  });
  app.route('/', federatedActions);
  return app;
}

function federatedEnv(db: ReturnType<typeof createTestDatabase>): Bindings {
  return {
    DB: db as unknown as Bindings['DB'],
    BASE_URL: 'https://flaxia.app',
    AP_DELIVERY_QUEUE: { async send() {} } as unknown as Bindings['AP_DELIVERY_QUEUE'],
  } as Bindings;
}

async function federatedRequest(
  app: Hono<AppEnv>,
  env: Bindings,
  body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const pending: Promise<unknown>[] = [];
  const executionCtx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) } as ExecutionContext;
  const response = await app.request(
    `/federated/posts/${REMOTE_POST_ID}/reply`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    env,
    executionCtx,
  );
  await Promise.all(pending);
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

async function seedFederatedDb(): Promise<ReturnType<typeof createTestDatabase>> {
  const db = createTestDatabase();
  await seedLocalUser(db, { id: VIEWER.id, username: VIEWER.username, displayName: VIEWER.display_name });
  await seedLocalUser(db, { id: 'victim-1', username: 'victim', displayName: 'Victim' });
  await db
    .prepare(
      `INSERT INTO posts (id, user_id, username, text, status, visibility, actor_id, ap_object_id, reply_count, reload_count, created_at)
       VALUES (?, 'remote-owner', 'alice@remote.example', 'remote original', 'published', 'public', ?, ?, 0, 0, ?)`,
    )
    .bind(REMOTE_POST_ID, REMOTE_ACTOR, REMOTE_NOTE, '2026-01-01T00:00:00.000Z')
    .run();
  await db
    .prepare('INSERT INTO custom_stamps (id, user_id, name, image_key) VALUES (?, ?, ?, ?)')
    .bind('stamp-1', 'victim-1', ':victim_stamp:', 'stamp/victim-1/abc.png')
    .run();
  return db;
}

describe('federated reply entitlement checks (server enforcement)', () => {
  it('rejects colored text from a free account and stores nothing', async () => {
    const db = await seedFederatedDb();
    try {
      const res = await federatedRequest(federatedApp(), federatedEnv(db), {
        text: '{red}hacked{/red}',
        postId: 'fed-color-reply',
      });
      assert.equal(res.status, 403);
      assert.equal(res.json.error, 'flaxia_plus_required');
      const row = await db.prepare('SELECT id FROM posts WHERE id = ?').bind('fed-color-reply').first();
      assert.equal(row, null, 'rejected federated reply must not be stored');
    } finally {
      db.close();
    }
  });

  it('rejects another user’s custom stamp and stores nothing', async () => {
    const db = await seedFederatedDb();
    try {
      const res = await federatedRequest(federatedApp(), federatedEnv(db), {
        text: 'stolen :victim_stamp:',
        postId: 'fed-stamp-reply',
      });
      assert.equal(res.status, 422);
      assert.match(String(res.json.error ?? ''), /Custom stamps must be owned by the author/);
      const row = await db.prepare('SELECT id FROM posts WHERE id = ?').bind('fed-stamp-reply').first();
      assert.equal(row, null, 'rejected federated reply must not be stored');
    } finally {
      db.close();
    }
  });
});
