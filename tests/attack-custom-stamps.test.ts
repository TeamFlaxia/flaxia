import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { BASE_URL, resetDb, seedUserAndLogin } from './helpers/setup.ts';

// 1x1 transparent PNG — enough for detectMimeType to see the magic bytes.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function uploadStamp(cookie: string, name: string): Promise<{ id: string; name: string; url: string }> {
  const form = new FormData();
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'stamp.png');
  form.append('name', name);
  const res = await fetch(`${BASE_URL}/api/stamps`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: form,
  });
  assert.equal(res.status, 201, `stamp upload failed: ${await res.clone().text()}`);
  return (await res.json()) as { id: string; name: string; url: string };
}

async function preparePost(cookie: string): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/posts/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ filename: 'post.txt' }),
  });
  assert.equal(res.status, 200, `prepare failed: ${await res.clone().text()}`);
  const data = (await res.json()) as { postId?: string };
  assert.ok(data.postId, 'prepare should return postId');
  return data.postId;
}

async function commitPost(cookie: string, text: string, extra: Record<string, unknown> = {}): Promise<Response> {
  const postId = await preparePost(cookie);
  return fetch(`${BASE_URL}/api/posts/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ postId, text, ...extra }),
  });
}

async function createPost(cookie: string, text = 'attack target'): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/posts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ text }),
  });
  assert.equal(res.status, 201, `create post failed: ${await res.clone().text()}`);
  const data = (await res.json()) as { id: string };
  return data.id;
}

async function react(cookie: string, postId: string, emoji: string): Promise<Response> {
  return fetch(`${BASE_URL}/api/posts/${postId}/reactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ emoji }),
  });
}

type PostDetail = {
  text?: string;
  post?: { text?: string };
  reactions?: Array<{ emoji: string; count: number; reacted: boolean; stamp_url?: string }>;
};

async function getPost(cookie: string, postId: string): Promise<PostDetail> {
  const res = await fetch(`${BASE_URL}/api/posts/${postId}`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200, `get post failed: ${await res.clone().text()}`);
  return (await res.json()) as PostDetail;
}

function postText(post: PostDetail): string {
  return post.post?.text ?? post.text ?? '';
}

function postReactions(post: PostDetail) {
  return post.post?.reactions ?? post.reactions ?? [];
}

async function userPosts(cookie: string, username: string): Promise<Array<{ id: string; text: string }>> {
  const res = await fetch(`${BASE_URL}/api/posts?username=${encodeURIComponent(username)}&limit=50`, {
    headers: { Cookie: cookie },
  });
  assert.equal(res.status, 200, `list posts failed: ${await res.clone().text()}`);
  const data = (await res.json()) as { posts: Array<{ id: string; text: string }> };
  return data.posts;
}

describe('custom stamp server-side validation (hacked client)', () => {
  beforeEach(resetDb);

  it('rejects reacting with another user’s custom stamp without storing it', async () => {
    const victim = await seedUserAndLogin('victim');
    const attacker = await seedUserAndLogin('attacker');
    await uploadStamp(victim.cookie, 'victim_stamp');
    const postId = await createPost(victim.cookie, 'victim post');

    const res = await react(attacker.cookie, postId, ':victim_stamp:');
    assert.ok(res.status >= 400 && res.status < 500, `expected 4xx, got ${res.status}`);
    assert.equal(res.status, 403);
    const body = (await res.json()) as { error?: string };
    assert.match(body.error ?? '', /not yours/i);

    const detail = await getPost(victim.cookie, postId);
    assert.equal(postReactions(detail).length, 0, 'unauthorized reaction must not be returned');
  });

  it('rejects arbitrary text as a reaction with 400', async () => {
    const victim = await seedUserAndLogin('victim');
    const attacker = await seedUserAndLogin('attacker');
    const postId = await createPost(victim.cookie, 'victim post');

    for (const emoji of ['hello world', 'not an emoji']) {
      const res = await react(attacker.cookie, postId, emoji);
      assert.equal(res.status, 400, `${emoji} must be rejected`);
      const body = (await res.json()) as { error?: string };
      assert.match(body.error ?? '', /Invalid emoji/i);
    }

    const detail = await getPost(victim.cookie, postId);
    assert.equal(postReactions(detail).length, 0);
  });

  it('allows reacting with an own custom stamp and exposes stamp_url to viewers', async () => {
    const attacker = await seedUserAndLogin('attacker');
    const viewer = await seedUserAndLogin('viewer');
    const stamp = await uploadStamp(attacker.cookie, 'mine_stamp');
    const postId = await createPost(viewer.cookie, 'viewer post');

    const res = await react(attacker.cookie, postId, ':mine_stamp:');
    assert.equal(res.status, 200, `own stamp reaction failed: ${await res.clone().text()}`);
    const data = (await res.json()) as {
      reactions?: Array<{ emoji: string; count: number; reacted: boolean; stamp_url?: string }>;
    };
    const entry = data.reactions?.find((r) => r.emoji === ':mine_stamp:');
    assert.ok(entry, 'own stamp reaction must be listed');
    assert.equal(entry.stamp_url, stamp.url);

    const detail = await getPost(viewer.cookie, postId);
    const shown = postReactions(detail).find((r) => r.emoji === ':mine_stamp:');
    assert.ok(shown, 'reaction must be visible to other viewers');
    assert.equal(shown.count, 1);
    assert.ok(
      shown.stamp_url?.startsWith('/api/images/stamp/attacker') || shown.stamp_url?.startsWith('/api/images/stamp/'),
      `stamp_url must point at the stamp image, got ${shown.stamp_url}`,
    );
  });

  it('keeps unknown external shortcodes allowed for federation compatibility', async () => {
    const victim = await seedUserAndLogin('victim');
    const attacker = await seedUserAndLogin('attacker');
    const postId = await createPost(victim.cookie, 'victim post');

    const res = await react(attacker.cookie, postId, ':blobcat:');
    assert.equal(res.status, 200, `unknown shortcode should stay accepted: ${await res.clone().text()}`);
    const data = (await res.json()) as {
      reactions?: Array<{ emoji: string; count: number; reacted: boolean; stamp_url?: string }>;
    };
    const entry = data.reactions?.find((r) => r.emoji === ':blobcat:');
    assert.ok(entry, 'unknown shortcode reaction must be listed');
    assert.equal(entry.stamp_url, undefined);
  });

  it('rejects a post containing another user’s custom stamp via POST /api/posts', async () => {
    const victim = await seedUserAndLogin('victim');
    const attacker = await seedUserAndLogin('attacker');
    await uploadStamp(victim.cookie, 'victim_stamp');

    const res = await fetch(`${BASE_URL}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: attacker.cookie },
      body: JSON.stringify({ text: 'stolen :victim_stamp:' }),
    });
    assert.equal(res.status, 422);
    const body = (await res.json()) as { error?: string };
    assert.match(body.error ?? '', /Custom stamps must be owned by the author/i);

    const posts = await userPosts(attacker.cookie, attacker.username);
    assert.equal(posts.length, 0, 'rejected post must not be created');
  });

  it('rejects victim stamps on prepare/commit, accepts own stamp, and rejects multipart bypass', async () => {
    const victim = await seedUserAndLogin('victim');
    const attacker = await seedUserAndLogin('attacker');
    await uploadStamp(victim.cookie, 'victim_stamp');
    await uploadStamp(attacker.cookie, 'attacker_stamp');

    const rejected = await commitPost(attacker.cookie, 'stolen :victim_stamp:');
    assert.equal(rejected.status, 422);
    const rejectedBody = (await rejected.json()) as { error?: string };
    assert.match(rejectedBody.error ?? '', /Custom stamps must be owned by the author/i);
    assert.equal((await userPosts(attacker.cookie, attacker.username)).length, 0);

    // Multipart commit takes a different parser branch but must enforce the same rule.
    const multipartPostId = await preparePost(attacker.cookie);
    const form = new FormData();
    form.append('postId', multipartPostId);
    form.append('text', 'multipart :victim_stamp:');
    const multipart = await fetch(`${BASE_URL}/api/posts/commit`, {
      method: 'POST',
      headers: { Cookie: attacker.cookie },
      body: form,
    });
    assert.equal(multipart.status, 422);

    const accepted = await commitPost(attacker.cookie, 'mine :attacker_stamp:');
    assert.equal(accepted.status, 200, `own stamp post failed: ${await accepted.clone().text()}`);
    const posts = await userPosts(attacker.cookie, attacker.username);
    assert.ok(
      posts.some((p) => p.text === 'mine :attacker_stamp:'),
      'own stamp post must be stored',
    );
  });

  it('rejects inserting a victim stamp on edit and accepts an own stamp', async () => {
    const victim = await seedUserAndLogin('victim');
    const attacker = await seedUserAndLogin('attacker');
    await uploadStamp(victim.cookie, 'victim_stamp');
    await uploadStamp(attacker.cookie, 'attacker_stamp');
    const postId = await createPost(attacker.cookie, 'plain post');

    const rejected = await fetch(`${BASE_URL}/api/posts/${postId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: attacker.cookie },
      body: JSON.stringify({ text: 'edited :victim_stamp:' }),
    });
    assert.equal(rejected.status, 422);
    const rejectedBody = (await rejected.json()) as { error?: string };
    assert.match(rejectedBody.error ?? '', /Custom stamps must be owned by the author/i);
    assert.equal(postText(await getPost(attacker.cookie, postId)), 'plain post');

    const accepted = await fetch(`${BASE_URL}/api/posts/${postId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: attacker.cookie },
      body: JSON.stringify({ text: 'edited :attacker_stamp:' }),
    });
    assert.equal(accepted.status, 200, `own stamp edit failed: ${await accepted.clone().text()}`);
    assert.equal(postText(await getPost(attacker.cookie, postId)), 'edited :attacker_stamp:');
  });

  it('rejects a victim stamp on a scheduled post edit and accepts an own stamp', async () => {
    const victim = await seedUserAndLogin('victim');
    const attacker = await seedUserAndLogin('attacker');
    await uploadStamp(victim.cookie, 'victim_stamp');
    await uploadStamp(attacker.cookie, 'attacker_stamp');

    const postId = crypto.randomUUID();
    const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const created = await fetch(`${BASE_URL}/api/posts/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: attacker.cookie },
      body: JSON.stringify({ postId, text: 'scheduled plain', hashtags: [], scheduledAt }),
    });
    assert.equal(created.status, 200, `scheduled create failed: ${await created.clone().text()}`);

    const rejected = await fetch(`${BASE_URL}/api/posts/${postId}/schedule`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: attacker.cookie },
      body: JSON.stringify({ text: 'scheduled :victim_stamp:' }),
    });
    assert.equal(rejected.status, 422);
    const rejectedBody = (await rejected.json()) as { error?: string };
    assert.match(rejectedBody.error ?? '', /Custom stamps must be owned by the author/i);

    const accepted = await fetch(`${BASE_URL}/api/posts/${postId}/schedule`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: attacker.cookie },
      body: JSON.stringify({ text: 'scheduled :attacker_stamp:' }),
    });
    assert.equal(accepted.status, 200, `own stamp scheduled edit failed: ${await accepted.clone().text()}`);
    const data = (await accepted.json()) as { post?: { text?: string } };
    assert.equal(data.post?.text, 'scheduled :attacker_stamp:');
  });

  it('rejects a victim stamp in reply commit and accepts an own stamp', async () => {
    const victim = await seedUserAndLogin('victim');
    const attacker = await seedUserAndLogin('attacker');
    await uploadStamp(victim.cookie, 'victim_stamp');
    await uploadStamp(attacker.cookie, 'attacker_stamp');
    const parentId = await createPost(victim.cookie, 'parent post');

    const rejected = await fetch(`${BASE_URL}/api/posts/${parentId}/replies/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: attacker.cookie },
      body: JSON.stringify({ replyId: crypto.randomUUID(), text: 'reply :victim_stamp:', hashtags: [] }),
    });
    assert.equal(rejected.status, 422);
    const rejectedBody = (await rejected.json()) as { error?: string };
    assert.match(rejectedBody.error ?? '', /Custom stamps must be owned by the author/i);

    const replyId = crypto.randomUUID();
    const accepted = await fetch(`${BASE_URL}/api/posts/${parentId}/replies/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: attacker.cookie },
      body: JSON.stringify({ replyId, text: 'reply :attacker_stamp:', hashtags: [] }),
    });
    assert.equal(accepted.status, 200, `own stamp reply failed: ${await accepted.clone().text()}`);
    const thread = await fetch(`${BASE_URL}/api/posts/${parentId}/thread`, {
      headers: { Cookie: attacker.cookie },
    });
    assert.equal(thread.status, 200);
    const threadData = (await thread.json()) as { replies?: Array<{ id: string; text: string }> };
    const reply = threadData.replies?.find((item) => item.id === replyId);
    assert.ok(reply, 'reply must appear in the thread');
    assert.equal(reply.text, 'reply :attacker_stamp:');
  });

  it('does not let another user delete a custom stamp', async () => {
    const victim = await seedUserAndLogin('victim');
    const attacker = await seedUserAndLogin('attacker');
    const stamp = await uploadStamp(victim.cookie, 'victim_stamp');

    const res = await fetch(`${BASE_URL}/api/stamps/${stamp.id}`, {
      method: 'DELETE',
      headers: { Cookie: attacker.cookie },
    });
    assert.equal(res.status, 404);

    const list = await fetch(`${BASE_URL}/api/stamps`, { headers: { Cookie: victim.cookie } });
    assert.equal(list.status, 200);
    const data = (await list.json()) as { stamps: Array<{ id: string }> };
    assert.ok(
      data.stamps.some((s) => s.id === stamp.id),
      'victim stamp must still exist',
    );
  });
});
