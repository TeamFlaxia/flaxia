import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { BASE_URL, resetDb, seedUserAndLogin } from './helpers/setup.ts';

// 1x1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function preparePost(cookie: string, body: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/api/posts/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
}

async function uploadKey(cookie: string, key: string, bytes: Buffer = PNG, contentType = 'image/png'): Promise<number> {
  const res = await fetch(`${BASE_URL}/api/upload/${key}`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': contentType },
    body: bytes,
  });
  return res.status;
}

async function commitJson(cookie: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${BASE_URL}/api/posts/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
}

async function commitReply(cookie: string, parentId: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${BASE_URL}/api/posts/${parentId}/replies/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
}

function futureEndsAt(ms = 60 * 60 * 1000): string {
  return new Date(Date.now() + ms).toISOString();
}

function pollBody(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    question: 'Best?',
    options: ['A', 'B'],
    multipleChoice: false,
    endsAt: futureEndsAt(),
    ...extra,
  };
}

describe('poll image counts as an attachment (server enforcement)', () => {
  beforeEach(resetDb);

  it('rejects a poll image that pushes attachments over the plan limit', async () => {
    const { cookie } = await seedUserAndLogin('poll-over-limit');
    const files = Array.from({ length: 4 }, (_, index) => ({
      filename: `f${index}.png`,
      contentType: 'image/png',
    }));
    const prep = await preparePost(cookie, { files });
    assert.equal(prep.status, 200, JSON.stringify(prep.data));
    const postId = prep.data.postId as string;
    const uploads = prep.data.uploads as Array<{ key: string }>;
    assert.equal(uploads.length, 4);
    for (const upload of uploads) {
      assert.equal(await uploadKey(cookie, upload.key), 200, `upload failed for ${upload.key}`);
    }

    const collidingKey = `gif/${postId}/1.gif`;
    assert.equal(await uploadKey(cookie, collidingKey), 200);

    const commit = await commitJson(cookie, {
      postId,
      text: 'four attachments plus a poll image',
      attachments: uploads.map((upload) => ({ key: upload.key, kind: 'image' })),
      poll: pollBody({ imageKey: collidingKey }),
    });
    const text = await commit.text();
    assert.equal(commit.status, 422, text);
    assert.match(text, /Maximum 4 attachments allowed|conflicts with an attachment slot/i);
  });

  it('rejects a poll image whose slot collides with an attachment slot', async () => {
    const { cookie } = await seedUserAndLogin('poll-slot-conflict');
    const files = Array.from({ length: 3 }, (_, index) => ({
      filename: `f${index}.png`,
      contentType: 'image/png',
    }));
    const prep = await preparePost(cookie, { files });
    assert.equal(prep.status, 200, JSON.stringify(prep.data));
    const postId = prep.data.postId as string;
    const uploads = prep.data.uploads as Array<{ key: string }>;
    for (const upload of uploads) {
      assert.equal(await uploadKey(cookie, upload.key), 200);
    }
    const collidingKey = `gif/${postId}/1.gif`;
    assert.equal(await uploadKey(cookie, collidingKey), 200);

    const commit = await commitJson(cookie, {
      postId,
      text: 'slot collision',
      attachments: uploads.map((upload) => ({ key: upload.key, kind: 'image' })),
      poll: pollBody({ imageKey: collidingKey }),
    });
    const text = await commit.text();
    assert.equal(commit.status, 422, text);
    assert.match(text, /Poll image conflicts with an attachment slot/i);
  });

  it('accepts three attachments plus one poll image on the free plan', async () => {
    const { cookie } = await seedUserAndLogin('poll-legit-budget');
    const files = Array.from({ length: 3 }, (_, index) => ({
      filename: `f${index}.png`,
      contentType: 'image/png',
    }));
    const prep = await preparePost(cookie, {
      files,
      pollImage: { filename: 'poll.png', contentType: 'image/png' },
    });
    assert.equal(prep.status, 200, JSON.stringify(prep.data));
    const postId = prep.data.postId as string;
    const uploads = prep.data.uploads as Array<{ key: string }>;
    const pollImageKey = prep.data.pollImageKey as string;
    for (const upload of uploads) {
      assert.equal(await uploadKey(cookie, upload.key), 200);
    }
    assert.equal(await uploadKey(cookie, pollImageKey), 200);

    const commit = await commitJson(cookie, {
      postId,
      text: 'three attachments plus a poll image',
      attachments: uploads.map((upload) => ({ key: upload.key, kind: 'image' })),
      poll: pollBody({ imageKey: pollImageKey }),
    });
    const text = await commit.text();
    assert.equal(commit.status, 200, text);
    const committed = JSON.parse(text) as { post?: { poll?: { imageKey?: string | null } } };
    assert.equal(committed.post?.poll?.imageKey, pollImageKey);
  });
});

describe('poll validation (server enforcement)', () => {
  beforeEach(resetDb);

  it('rejects a poll without a valid future endsAt or with multipleChoice enabled', async () => {
    const { cookie } = await seedUserAndLogin('poll-validation');
    const base = {
      postId: crypto.randomUUID(),
      text: 'poll attack',
    };
    const invalidPolls: Array<{ label: string; poll: Record<string, unknown> }> = [
      { label: 'missing endsAt', poll: { question: 'Q', options: ['A', 'B'], multipleChoice: false } },
      { label: 'null endsAt', poll: { question: 'Q', options: ['A', 'B'], multipleChoice: false, endsAt: null } },
      {
        label: 'past endsAt',
        poll: {
          question: 'Q',
          options: ['A', 'B'],
          multipleChoice: false,
          endsAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        },
      },
      {
        label: 'far future endsAt',
        poll: {
          question: 'Q',
          options: ['A', 'B'],
          multipleChoice: false,
          endsAt: '2099-01-01T00:00:00.000Z',
        },
      },
      {
        label: 'invalid endsAt',
        poll: { question: 'Q', options: ['A', 'B'], multipleChoice: false, endsAt: 'tomorrow' },
      },
    ];

    for (const { label, poll } of invalidPolls) {
      const res = await commitJson(cookie, { ...base, postId: crypto.randomUUID(), poll });
      assert.equal(res.status, 422, `${label}: ${await res.clone().text()}`);
    }

    const multipleChoice = await commitJson(cookie, {
      ...base,
      postId: crypto.randomUUID(),
      poll: pollBody({ multipleChoice: true }),
    });
    const multipleText = await multipleChoice.text();
    assert.equal(multipleChoice.status, 422, multipleText);
    assert.match(multipleText, /Multiple-choice polls are not supported/i);
  });

  it('accepts a poll with a valid future endsAt normalized to UTC ISO', async () => {
    const { cookie } = await seedUserAndLogin('poll-valid-end');
    const postId = crypto.randomUUID();
    const endsAt = futureEndsAt();
    const res = await commitJson(cookie, {
      postId,
      text: 'valid timed poll',
      poll: pollBody({ endsAt }),
    });
    const text = await res.text();
    assert.equal(res.status, 200, text);

    const read = await fetch(`${BASE_URL}/api/polls/${postId}`);
    assert.equal(read.status, 200);
    const data = (await read.json()) as {
      poll: { ends_at: string | null };
      options: Array<{ label: string }>;
    };
    assert.equal(data.poll.ends_at, endsAt);
    assert.deepEqual(
      data.options.map((option) => option.label),
      ['A', 'B'],
    );
  });
});

describe('video comment length (server enforcement)', () => {
  beforeEach(resetDb);

  it('rejects comments longer than 100 chars on a video anchor and keeps plain replies at 200', async () => {
    const { cookie } = await seedUserAndLogin('video-comment-limit');
    const prep = await preparePost(cookie, { filename: 'clip.mp4', contentType: 'video/mp4' });
    assert.equal(prep.status, 200, JSON.stringify(prep.data));
    const parentId = prep.data.postId as string;
    const gifKey = prep.data.gifKey as string;
    assert.ok(gifKey.startsWith(`video/`), `expected a video key, got ${gifKey}`);

    const parentCommit = await commitJson(cookie, { postId: parentId, text: 'a video post', gifKey });
    assert.equal(parentCommit.status, 200, await parentCommit.clone().text());

    const longComment = await commitReply(cookie, parentId, {
      replyId: crypto.randomUUID(),
      text: 'a'.repeat(150),
      hashtags: [],
      media: { attachmentKey: gifKey, timeMs: 1000 },
    });
    assert.equal(longComment.status, 422, await longComment.clone().text());

    const shortComment = await commitReply(cookie, parentId, {
      replyId: crypto.randomUUID(),
      text: 'short video comment',
      hashtags: [],
      media: { attachmentKey: gifKey, timeMs: 1000 },
    });
    assert.equal(shortComment.status, 200, await shortComment.clone().text());

    // Replies without a media anchor still allow up to 200 characters.
    const plainReply = await commitReply(cookie, parentId, {
      replyId: crypto.randomUUID(),
      text: 'b'.repeat(150),
      hashtags: [],
    });
    assert.equal(plainReply.status, 200, await plainReply.clone().text());
  });
});

describe('hashtag limits (server enforcement)', () => {
  beforeEach(resetDb);

  it('rejects six hashtags on one-step post creation and commit', async () => {
    const { cookie } = await seedUserAndLogin('hashtag-cap');
    const text = '#one #two #three #four #five #six';

    const oneStep = await fetch(`${BASE_URL}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ text }),
    });
    assert.equal(oneStep.status, 422, await oneStep.clone().text());

    const commit = await commitJson(cookie, {
      postId: crypto.randomUUID(),
      text,
      hashtags: [],
    });
    assert.equal(commit.status, 422, await commit.clone().text());

    const valid = await commitJson(cookie, {
      postId: crypto.randomUUID(),
      text: '#one #two #three #four #five',
      hashtags: ['one', 'two', 'three', 'four', 'five'],
    });
    assert.equal(valid.status, 200, await valid.clone().text());
  });

  it('rejects reply hashtags that do not match the text and caps derived hashtags', async () => {
    const { cookie } = await seedUserAndLogin('reply-hashtag-cap');
    const parent = await fetch(`${BASE_URL}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ text: 'hashtag parent' }),
    });
    assert.equal(parent.status, 201, await parent.clone().text());
    const parentId = ((await parent.json()) as { id: string }).id;

    const mismatched = await commitReply(cookie, parentId, {
      replyId: crypto.randomUUID(),
      text: 'hi',
      hashtags: ['spam'],
    });
    assert.equal(mismatched.status, 422, await mismatched.clone().text());

    const tooMany = await commitReply(cookie, parentId, {
      replyId: crypto.randomUUID(),
      text: '#one #two #three #four #five #six',
      hashtags: [],
    });
    assert.equal(tooMany.status, 422, await tooMany.clone().text());

    const valid = await commitReply(cookie, parentId, {
      replyId: crypto.randomUUID(),
      text: 'hello #world',
      hashtags: ['world'],
    });
    const validText = await valid.clone().text();
    assert.equal(valid.status, 200, validText);
    const body = JSON.parse(validText) as { reply?: { hashtags?: string } };
    assert.deepEqual(JSON.parse(body.reply?.hashtags ?? '[]'), ['world']);
  });
});

describe('poll result visibility (server enforcement)', () => {
  beforeEach(resetDb);

  it('hides votes_count from non-voters until they vote or the poll expires', async () => {
    const { cookie, username } = await seedUserAndLogin('poll-visibility');
    const postId = crypto.randomUUID();
    const endsAt = futureEndsAt(4000);
    const commit = await commitJson(cookie, {
      postId,
      text: 'visibility poll',
      poll: pollBody({ endsAt }),
    });
    assert.equal(commit.status, 200, await commit.clone().text());

    type Option = { id: string; label: string; votes_count?: number };
    type PollPayload = {
      poll: { id: string; ends_at?: string };
      options: Option[];
      userVote: string | null;
      expired: boolean;
    };

    const anonRes = await fetch(`${BASE_URL}/api/polls/${postId}`);
    assert.equal(anonRes.status, 200);
    const anon = (await anonRes.json()) as PollPayload;
    for (const option of anon.options) {
      assert.equal('votes_count' in option, false, 'anonymous non-voter must not see votes_count');
    }

    const detailRes = await fetch(`${BASE_URL}/api/posts/${postId}`);
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as { poll?: { options?: Option[] } };
    const detailOptions = detail.poll?.options ?? [];
    assert.ok(detailOptions.length > 0, 'post detail must include poll options');
    for (const option of detailOptions) {
      assert.equal('votes_count' in option, false, 'post detail must hide votes_count from non-voters');
    }

    const feedRes = await fetch(`${BASE_URL}/api/posts?username=${encodeURIComponent(username)}`);
    assert.equal(feedRes.status, 200);
    const feed = (await feedRes.json()) as { posts: Array<{ id: string; poll?: { options?: Option[] } }> };
    const feedPost = feed.posts.find((post) => post.id === postId);
    assert.ok(feedPost, 'created poll post must appear in the author feed');
    for (const option of feedPost.poll?.options ?? []) {
      assert.equal('votes_count' in option, false, 'feed must hide votes_count from non-voters');
    }

    const optionId = anon.options[0].id;
    const voteRes = await fetch(`${BASE_URL}/api/polls/${anon.poll.id}/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ optionId }),
    });
    assert.equal(voteRes.status, 200, await voteRes.clone().text());

    const voterRes = await fetch(`${BASE_URL}/api/polls/${postId}`, { headers: { Cookie: cookie } });
    assert.equal(voterRes.status, 200);
    const voter = (await voterRes.json()) as PollPayload;
    assert.equal(voter.userVote, optionId);
    assert.equal(voter.options[0].votes_count, 1, 'voter must see up-to-date counts');

    const anonAfter = (await (await fetch(`${BASE_URL}/api/polls/${postId}`)).json()) as PollPayload;
    for (const option of anonAfter.options) {
      assert.equal('votes_count' in option, false, 'another user voting must not reveal counts to non-voters');
    }

    const waitMs = Math.max(0, Date.parse(endsAt) - Date.now()) + 250;
    await new Promise((resolve) => setTimeout(resolve, waitMs));

    const expiredRes = await fetch(`${BASE_URL}/api/polls/${postId}`);
    assert.equal(expiredRes.status, 200);
    const expired = (await expiredRes.json()) as PollPayload;
    assert.equal(expired.expired, true);
    assert.equal(expired.options[0].votes_count, 1, 'expired poll must reveal counts to everyone');
  });
});
