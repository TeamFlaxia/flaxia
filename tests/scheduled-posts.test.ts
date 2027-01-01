import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { BASE_URL, resetDb, seedUserAndLogin } from './helpers/setup.ts';

async function commitScheduled(cookie: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${BASE_URL}/api/posts/commit`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function patchScheduled(cookie: string, postId: string, body: unknown): Promise<Response> {
  return fetch(`${BASE_URL}/api/posts/${postId}/schedule`, {
    method: 'PATCH',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// 1x1 transparent PNG — enough for the upload MIME sniff to see the magic bytes.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function createScheduledPostWithImage(
  cookie: string,
  text: string,
  scheduledAt: string,
): Promise<{ postId: string; key: string }> {
  const prepRes = await fetch(`${BASE_URL}/api/posts/prepare`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: [{ filename: 'scheduled.png', contentType: 'image/png' }] }),
  });
  assert.equal(prepRes.status, 200, await prepRes.clone().text());
  const prep = (await prepRes.json()) as {
    postId: string;
    uploads: Array<{ key: string; uploadUrl: string }>;
  };
  const upload = prep.uploads[0];
  const uploadRes = await fetch(upload.uploadUrl, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'image/png' },
    body: PNG,
  });
  assert.equal(uploadRes.status, 200, await uploadRes.clone().text());
  const commitRes = await commitScheduled(cookie, {
    postId: prep.postId,
    text,
    hashtags: [],
    scheduledAt,
    attachments: [{ key: upload.key, kind: 'image' }],
  });
  assert.equal(commitRes.status, 200, await commitRes.clone().text());
  return { postId: prep.postId, key: upload.key };
}

async function timelineIds(cookie?: string): Promise<string[]> {
  const res = await fetch(`${BASE_URL}/api/posts?limit=50`, {
    headers: cookie ? { Cookie: cookie } : undefined,
  });
  assert.equal(res.status, 200);
  const data = (await res.json()) as { posts: Array<{ id: string }> };
  return data.posts.map((post) => post.id);
}

describe('scheduled posts API', () => {
  beforeEach(resetDb);

  it('creates a scheduled post, lists it, hides it from the timeline, and publishes now', async () => {
    const { cookie } = await seedUserAndLogin('scheduled');
    const postId = crypto.randomUUID();
    const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const created = await commitScheduled(cookie, {
      postId,
      text: 'scheduled post',
      hashtags: [],
      scheduledAt,
    });
    const createdText = await created.text();
    assert.equal(created.status, 200, createdText);
    const createdData = JSON.parse(createdText) as {
      post: { id: string; status: string; scheduled_at: string };
    };
    assert.equal(createdData.post.status, 'scheduled');
    assert.equal(createdData.post.scheduled_at, scheduledAt);

    assert.ok(!(await timelineIds()).includes(postId), 'scheduled post must not appear in the public timeline');

    const unauthList = await fetch(`${BASE_URL}/api/posts/scheduled`);
    assert.equal(unauthList.status, 401);

    const listRes = await fetch(`${BASE_URL}/api/posts/scheduled`, { headers: { Cookie: cookie } });
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as {
      posts: Array<{
        id: string;
        status: string;
        scheduled_at: string;
        attachments?: unknown[];
        reactions?: unknown[];
      }>;
    };
    const listed = listData.posts.find((post) => post.id === postId);
    assert.ok(listed, 'scheduled post must be listed');
    assert.equal(listed.status, 'scheduled');
    assert.equal(listed.scheduled_at, scheduledAt);
    assert.deepEqual(listed.attachments, []);
    assert.deepEqual(listed.reactions, []);

    // Another account cannot publish it.
    const { cookie: otherCookie } = await seedUserAndLogin('scheduled-other');
    const forbidden = await fetch(`${BASE_URL}/api/posts/${postId}/publish-now`, {
      method: 'POST',
      headers: { Cookie: otherCookie },
    });
    assert.equal(forbidden.status, 403);

    const publishRes = await fetch(`${BASE_URL}/api/posts/${postId}/publish-now`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(publishRes.status, 200);
    const published = (await publishRes.json()) as { post: { id: string; status: string } };
    assert.equal(published.post.status, 'published');
    assert.ok((await timelineIds()).includes(postId), 'published post must appear in the timeline');

    const publishAgain = await fetch(`${BASE_URL}/api/posts/${postId}/publish-now`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(publishAgain.status, 400);

    const listAfter = await fetch(`${BASE_URL}/api/posts/scheduled`, { headers: { Cookie: cookie } });
    const listAfterData = (await listAfter.json()) as { posts: Array<{ id: string }> };
    assert.ok(!listAfterData.posts.some((post) => post.id === postId));
  });

  it('accepts scheduledAt as a multipart form field', async () => {
    const { cookie } = await seedUserAndLogin('scheduled-form');
    const postId = crypto.randomUUID();
    const scheduledAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const form = new FormData();
    form.set('postId', postId);
    form.set('text', 'multipart scheduled');
    form.set('scheduledAt', scheduledAt);
    const res = await fetch(`${BASE_URL}/api/posts/commit`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: form,
    });
    const resText = await res.text();
    assert.equal(res.status, 200, resText);
    const data = JSON.parse(resText) as { post: { status: string; scheduled_at: string } };
    assert.equal(data.post.status, 'scheduled');
    assert.equal(data.post.scheduled_at, scheduledAt);
  });

  it('auto-publishes a due scheduled post on GET /api/posts', async () => {
    const { cookie } = await seedUserAndLogin('scheduled-due');
    const postId = crypto.randomUUID();
    const scheduledAt = new Date(Date.now() + 1500).toISOString();
    const created = await commitScheduled(cookie, {
      postId,
      text: 'due scheduled post',
      hashtags: [],
      scheduledAt,
    });
    assert.equal(created.status, 200, await created.clone().text());

    const target = Date.parse(scheduledAt);
    const waitMs = Math.max(0, target - Date.now() + 150);
    await new Promise((resolve) => setTimeout(resolve, waitMs));

    const ids = await timelineIds();
    assert.ok(ids.includes(postId), 'due scheduled post must be published before the timeline query');

    const fetched = await fetch(`${BASE_URL}/api/posts/${postId}`, { headers: { Cookie: cookie } });
    assert.equal(fetched.status, 200);
    const post = (await fetched.json()) as { status: string };
    assert.equal(post.status, 'published');
  });

  it('rejects malformed, past, and too-far scheduledAt values', async () => {
    const { cookie } = await seedUserAndLogin('scheduled-invalid');
    const cases = [
      'not-a-date',
      new Date(Date.now() - 60 * 1000).toISOString(),
      new Date(Date.now() + 2 * 366 * 24 * 60 * 60 * 1000).toISOString(),
    ];
    for (const scheduledAt of cases) {
      const postId = crypto.randomUUID();
      const res = await commitScheduled(cookie, {
        postId,
        text: 'invalid scheduled post',
        hashtags: [],
        scheduledAt,
      });
      assert.equal(res.status, 422, `expected 422 for ${scheduledAt}`);
    }
    const listRes = await fetch(`${BASE_URL}/api/posts/scheduled`, { headers: { Cookie: cookie } });
    const listData = (await listRes.json()) as { posts: Array<{ id: string }> };
    assert.equal(listData.posts.length, 0);
  });

  it('lets the owner delete a scheduled post', async () => {
    const { cookie } = await seedUserAndLogin('scheduled-delete');
    const postId = crypto.randomUUID();
    const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const created = await commitScheduled(cookie, {
      postId,
      text: 'delete scheduled post',
      hashtags: [],
      scheduledAt,
    });
    assert.equal(created.status, 200, await created.clone().text());

    const deleted = await fetch(`${BASE_URL}/api/posts/${postId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(deleted.status, 200);

    const listRes = await fetch(`${BASE_URL}/api/posts/scheduled`, { headers: { Cookie: cookie } });
    const listData = (await listRes.json()) as { posts: Array<{ id: string }> };
    assert.ok(!listData.posts.some((post) => post.id === postId));
  });

  it('edits text and reschedules an owned scheduled post while preserving id and attachments', async () => {
    const { cookie, username } = await seedUserAndLogin('scheduled-edit');
    const originalAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const { postId, key } = await createScheduledPostWithImage(cookie, 'original scheduled text', originalAt);
    const newAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const updatedText = `updated #tag @${username}`;

    const res = await patchScheduled(cookie, postId, { text: updatedText, scheduledAt: newAt });
    const resText = await res.text();
    assert.equal(res.status, 200, resText);
    const data = JSON.parse(resText) as {
      post: {
        id: string;
        status: string;
        text: string;
        hashtags: string;
        mentions: string;
        scheduled_at: string;
        edited_at?: string | null;
        attachments?: Array<{ r2_key: string }>;
      };
    };
    assert.equal(data.post.id, postId, 'post id must be preserved');
    assert.equal(data.post.status, 'scheduled');
    assert.equal(data.post.text, updatedText);
    assert.deepEqual(JSON.parse(data.post.hashtags), ['tag']);
    assert.ok(data.post.mentions.includes(username), 'mentions must be resolved for the edited text');
    assert.equal(data.post.scheduled_at, newAt);
    assert.ok(typeof data.post.edited_at === 'string' && data.post.edited_at.length > 0, 'edited_at must be set');
    assert.equal(data.post.attachments?.length, 1, 'attachments must be preserved');
    assert.equal(data.post.attachments?.[0]?.r2_key, key);

    const listRes = await fetch(`${BASE_URL}/api/posts/scheduled`, { headers: { Cookie: cookie } });
    const listData = (await listRes.json()) as {
      posts: Array<{
        id: string;
        text: string;
        scheduled_at: string;
        attachments?: Array<{ r2_key: string }>;
      }>;
    };
    const listed = listData.posts.find((post) => post.id === postId);
    assert.ok(listed, 'edited post must stay listed');
    assert.equal(listed.text, updatedText);
    assert.equal(listed.scheduled_at, newAt);
    assert.equal(listed.attachments?.length, 1);
  });

  it('leaves text untouched on scheduledAt-only edits and scheduled_at untouched on text-only edits', async () => {
    const { cookie } = await seedUserAndLogin('scheduled-partial');
    const originalAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const { postId, key } = await createScheduledPostWithImage(cookie, 'partial edit text', originalAt);

    const newAt = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
    const reschedule = await patchScheduled(cookie, postId, { scheduledAt: newAt });
    assert.equal(reschedule.status, 200, await reschedule.clone().text());
    const rescheduled = (await reschedule.json()) as {
      post: {
        id: string;
        text: string;
        scheduled_at: string;
        edited_at?: string | null;
        attachments?: Array<{ r2_key: string }>;
      };
    };
    assert.equal(rescheduled.post.id, postId);
    assert.equal(rescheduled.post.text, 'partial edit text');
    assert.equal(rescheduled.post.scheduled_at, newAt);
    assert.equal(rescheduled.post.edited_at ?? null, null, 'rescheduling alone must not set edited_at');
    assert.equal(rescheduled.post.attachments?.[0]?.r2_key, key);

    const textOnly = await patchScheduled(cookie, postId, { text: 'only text changed' });
    assert.equal(textOnly.status, 200, await textOnly.clone().text());
    const textData = (await textOnly.json()) as {
      post: { text: string; scheduled_at: string; edited_at?: string | null; attachments?: Array<{ r2_key: string }> };
    };
    assert.equal(textData.post.text, 'only text changed');
    assert.equal(textData.post.scheduled_at, newAt, 'text-only edit must keep the rescheduled instant');
    assert.ok(textData.post.edited_at, 'text-only edit sets edited_at');
    assert.equal(textData.post.attachments?.[0]?.r2_key, key);
  });

  it('rejects invalid schedule edit payloads', async () => {
    const { cookie } = await seedUserAndLogin('scheduled-edit-invalid');
    const postId = crypto.randomUUID();
    const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const created = await commitScheduled(cookie, {
      postId,
      text: 'valid scheduled post',
      hashtags: [],
      scheduledAt,
    });
    assert.equal(created.status, 200, await created.clone().text());

    const cases: unknown[] = [
      {},
      { text: '' },
      { text: 'x'.repeat(201) },
      { text: 123 },
      { text: '#a #b #c #d #e #f' },
      { scheduledAt: null },
      { scheduledAt: 'not-a-date' },
      { scheduledAt: new Date(Date.now() - 60 * 1000).toISOString() },
      { scheduledAt: new Date(Date.now() + 2 * 366 * 24 * 60 * 60 * 1000).toISOString() },
    ];
    for (const body of cases) {
      const res = await patchScheduled(cookie, postId, body);
      assert.equal(res.status, 422, `expected 422 for ${JSON.stringify(body)}`);
    }

    const malformed = await fetch(`${BASE_URL}/api/posts/${postId}/schedule`, {
      method: 'PATCH',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: '{not json',
    });
    assert.equal(malformed.status, 422);

    for (const raw of ['[]', '"text"', 'null']) {
      const res = await fetch(`${BASE_URL}/api/posts/${postId}/schedule`, {
        method: 'PATCH',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: raw,
      });
      assert.equal(res.status, 422, `expected 422 for non-object body ${raw}`);
    }

    const badId = await patchScheduled(cookie, 'bad id!', { text: 'x' });
    assert.equal(badId.status, 422);
  });

  it('enforces auth, ownership, and scheduled state on schedule edits', async () => {
    const { cookie } = await seedUserAndLogin('scheduled-edit-auth');
    const { cookie: otherCookie } = await seedUserAndLogin('scheduled-edit-other');
    const postId = crypto.randomUUID();
    const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const created = await commitScheduled(cookie, {
      postId,
      text: 'owned scheduled post',
      hashtags: [],
      scheduledAt,
    });
    assert.equal(created.status, 200, await created.clone().text());

    const unauth = await fetch(`${BASE_URL}/api/posts/${postId}/schedule`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'nope' }),
    });
    assert.equal(unauth.status, 401);

    const other = await patchScheduled(otherCookie, postId, { text: 'hijack' });
    assert.equal(other.status, 404, 'non-owner must not learn the post exists');

    const missing = await patchScheduled(cookie, crypto.randomUUID(), { text: 'missing' });
    assert.equal(missing.status, 404);

    const publishedId = crypto.randomUUID();
    const published = await commitScheduled(cookie, { postId: publishedId, text: 'already published', hashtags: [] });
    assert.equal(published.status, 200, await published.clone().text());
    const editPublished = await patchScheduled(cookie, publishedId, { text: 'not scheduled' });
    assert.equal(editPublished.status, 409);

    const publishNow = await fetch(`${BASE_URL}/api/posts/${postId}/publish-now`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(publishNow.status, 200);
    const afterPublish = await patchScheduled(cookie, postId, { text: 'too late' });
    assert.equal(afterPublish.status, 409);

    const deletedId = crypto.randomUUID();
    const deletedSeed = await commitScheduled(cookie, {
      postId: deletedId,
      text: 'to be deleted',
      hashtags: [],
      scheduledAt,
    });
    assert.equal(deletedSeed.status, 200, await deletedSeed.clone().text());
    const deleted = await fetch(`${BASE_URL}/api/posts/${deletedId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(deleted.status, 200);
    const afterDelete = await patchScheduled(cookie, deletedId, { text: 'gone' });
    assert.equal(afterDelete.status, 404);
  });

  it('serves a scheduled attachment to its owner with private caching and hides it from others', async () => {
    const { cookie } = await seedUserAndLogin('scheduled-media');
    const { cookie: otherCookie } = await seedUserAndLogin('scheduled-media-other');
    const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const { key } = await createScheduledPostWithImage(cookie, 'scheduled image post', scheduledAt);

    const owner = await fetch(`${BASE_URL}/api/images/${key}`, { headers: { Cookie: cookie } });
    assert.equal(owner.status, 200, await owner.clone().text());
    const cacheControl = owner.headers.get('Cache-Control') ?? '';
    assert.match(cacheControl, /private/);
    assert.match(cacheControl, /no-store/);
    assert.doesNotMatch(cacheControl, /public/);

    const anonymous = await fetch(`${BASE_URL}/api/images/${key}`);
    assert.equal(anonymous.status, 404);

    const other = await fetch(`${BASE_URL}/api/images/${key}`, { headers: { Cookie: otherCookie } });
    assert.equal(other.status, 404);
  });
});
