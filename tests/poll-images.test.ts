import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { parseAttachmentKey } from '../functions/lib/attachments.ts';
import { BASE_URL, resetDb, seedUserAndLogin } from './helpers/setup.ts';

// 1x1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function preparePost(cookie: string, body: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/api/posts/prepare`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
}

async function uploadPng(url: string, cookie: string): Promise<number> {
  const res = await fetch(url, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'image/png' },
    body: PNG,
  });
  return res.status;
}

function pollBody(imageKey?: string) {
  return {
    question: 'Best?',
    options: ['A', 'B'],
    multipleChoice: false,
    endsAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    ...(imageKey !== undefined ? { imageKey } : {}),
  };
}

describe('poll images API', () => {
  beforeEach(resetDb);

  it('prepares and commits a poll image and returns it on read', async () => {
    const { cookie } = await seedUserAndLogin('poll-img');
    const prep = await preparePost(cookie, {
      files: [],
      pollImage: { filename: 'poll.png', contentType: 'image/png' },
    });
    assert.equal(prep.status, 200);
    const postId = prep.data.postId as string;
    const pollImageKey = prep.data.pollImageKey as string;
    const pollImageUploadUrl = prep.data.pollImageUploadUrl as string;
    assert.deepEqual(prep.data.uploads, []);
    assert.equal(pollImageKey, `gif/${postId}/1.png`);
    assert.equal(parseAttachmentKey(pollImageKey)?.kind, 'image');
    assert.equal(parseAttachmentKey(pollImageKey)?.postId, postId);
    assert.equal(await uploadPng(pollImageUploadUrl, cookie), 200);

    const commit = await fetch(`${BASE_URL}/api/posts/commit`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ postId, text: 'poll with image', poll: pollBody(pollImageKey) }),
    });
    const commitText = await commit.text();
    assert.equal(commit.status, 200, commitText);
    const committed = JSON.parse(commitText) as {
      post: { poll?: { imageKey?: string | null; options: unknown[] } };
    };
    assert.equal(committed.post.poll?.imageKey, pollImageKey);
    assert.equal(committed.post.poll?.options.length, 2);

    const read = await fetch(`${BASE_URL}/api/posts/${postId}`);
    assert.equal(read.status, 200);
    const post = (await read.json()) as {
      poll?: { imageKey?: string | null; question: string; options: Array<{ label: string }> };
    };
    assert.equal(post.poll?.imageKey, pollImageKey);
    assert.equal(post.poll?.question, 'Best?');
    assert.deepEqual(
      post.poll?.options.map((option) => option.label),
      ['A', 'B'],
    );
  });

  it('counts the poll image against the plan attachment limit', async () => {
    const { cookie } = await seedUserAndLogin('poll-limit');
    const fourFiles = Array.from({ length: 4 }, (_, index) => ({ filename: `f${index}.png` }));
    const rejected = await preparePost(cookie, {
      files: fourFiles,
      pollImage: { filename: 'poll.png', contentType: 'image/png' },
    });
    assert.equal(rejected.status, 400);

    const threeFiles = Array.from({ length: 3 }, (_, index) => ({ filename: `g${index}.png` }));
    const accepted = await preparePost(cookie, {
      files: threeFiles,
      pollImage: { filename: 'poll.png', contentType: 'image/png' },
    });
    assert.equal(accepted.status, 200);
    const uploads = accepted.data.uploads as Array<{ key: string }>;
    assert.equal(uploads.length, 3);
    const pollImageKey = accepted.data.pollImageKey as string;
    assert.equal(parseAttachmentKey(pollImageKey)?.position, 4);
  });

  it('returns legacy single-file keys and a poll image slot together', async () => {
    const { cookie } = await seedUserAndLogin('poll-legacy');
    const prep = await preparePost(cookie, {
      filename: 'legacy.png',
      pollImage: { filename: 'poll.png', contentType: 'image/png' },
    });
    assert.equal(prep.status, 200);
    const postId = prep.data.postId as string;
    assert.equal(prep.data.gifKey, `gif/${postId}.png`);
    assert.equal(prep.data.pollImageKey, `gif/${postId}/1.png`);
    assert.ok(typeof prep.data.pollImageUploadUrl === 'string');
  });

  it('rejects non-image pollImage uploads at prepare', async () => {
    const { cookie } = await seedUserAndLogin('poll-kind');
    const zip = await preparePost(cookie, {
      files: [],
      pollImage: { filename: 'game.zip', contentType: 'application/zip' },
    });
    assert.equal(zip.status, 400);
    const pdf = await preparePost(cookie, {
      files: [],
      pollImage: { filename: 'doc.pdf', contentType: 'application/pdf' },
    });
    assert.equal(pdf.status, 400);
  });

  it('rejects invalid, foreign, and duplicate poll image keys at commit', async () => {
    const { cookie } = await seedUserAndLogin('poll-invalid');
    const first = await preparePost(cookie, {
      files: [],
      pollImage: { filename: 'poll.png', contentType: 'image/png' },
    });
    assert.equal(first.status, 200);
    const firstPostId = first.data.postId as string;
    const firstKey = first.data.pollImageKey as string;

    const second = await preparePost(cookie, {
      files: [],
      pollImage: { filename: 'poll2.png', contentType: 'image/png' },
    });
    assert.equal(second.status, 200);
    const secondKey = second.data.pollImageKey as string;

    const invalidRes = await fetch(`${BASE_URL}/api/posts/commit`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ postId: firstPostId, text: 'bad poll image', poll: pollBody('not-a-key') }),
    });
    assert.equal(invalidRes.status, 422);

    const foreignRes = await fetch(`${BASE_URL}/api/posts/commit`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ postId: firstPostId, text: 'foreign poll image', poll: pollBody(secondKey) }),
    });
    assert.equal(foreignRes.status, 422);

    assert.equal(await uploadPng(first.data.pollImageUploadUrl as string, cookie), 200);
    const duplicateRes = await fetch(`${BASE_URL}/api/posts/commit`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        postId: firstPostId,
        text: 'duplicate poll image',
        attachments: [{ key: firstKey, kind: 'image' }],
        poll: pollBody(firstKey),
      }),
    });
    assert.equal(duplicateRes.status, 422);
  });

  it('still creates a poll without an image', async () => {
    const { cookie } = await seedUserAndLogin('poll-no-img');
    const postId = crypto.randomUUID();
    const commit = await fetch(`${BASE_URL}/api/posts/commit`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ postId, text: 'plain poll', poll: pollBody() }),
    });
    const commitText = await commit.text();
    assert.equal(commit.status, 200, commitText);
    const committed = JSON.parse(commitText) as {
      post: { poll?: { imageKey?: string | null; options: unknown[] } };
    };
    assert.equal(committed.post.poll?.options.length, 2);
    assert.equal(committed.post.poll?.imageKey, null);

    const read = await fetch(`${BASE_URL}/api/posts/${postId}`);
    assert.equal(read.status, 200);
    const post = (await read.json()) as { poll?: { imageKey?: string | null } };
    assert.equal(post.poll?.imageKey, null);
  });
});
