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
});
