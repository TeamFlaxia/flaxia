// submitPost must unwrap the commit endpoint's `{ post }` envelope and return
// the Post itself. The old `{ post: Post }['post']` cast was type-only, so the
// callers received the envelope and `post.id` was undefined, which navigated
// to /thread/undefined after quoting a post.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { submitPost } from '../src/lib/composer/submit.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const createdPost = {
  id: 'p_test123',
  text: 'hello world',
  created_at: '2026-01-01T00:00:00.000Z',
};

function stubCommit(): { urls: string[]; bodies: Array<FormData | string | null> } {
  const urls: string[] = [];
  const bodies: Array<FormData | string | null> = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(String(input));
    bodies.push(init?.body instanceof FormData ? init.body : typeof init?.body === 'string' ? init.body : null);
    return new Response(JSON.stringify({ post: createdPost }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { urls, bodies };
}

const baseInput = {
  text: 'hello world',
  selectedFile: null,
  selectedMedia: [],
  selectedThumbnail: null,
  poll: null,
};

test('JSON commit branch returns the unwrapped Post', async () => {
  const stub = stubCommit();

  const post = await submitPost(baseInput);

  assert.equal(post.id, 'p_test123');
  assert.equal('post' in post, false, 'envelope key must not survive the unwrap');
  assert.deepEqual(stub.urls, ['/api/posts/commit']);
  assert.equal(stub.bodies[0] instanceof FormData, false, 'plain branch should not send FormData');
});

test('thumbnail (FormData) commit branch returns the unwrapped Post', async () => {
  const stub = stubCommit();
  const selectedThumbnail = new File([new Uint8Array([1, 2, 3])], 'thumb.png', { type: 'image/png' });

  const post = await submitPost({ ...baseInput, selectedThumbnail });

  assert.equal(post.id, 'p_test123');
  assert.equal('post' in post, false, 'envelope key must not survive the unwrap');
  assert.deepEqual(stub.urls, ['/api/posts/commit']);
  assert.ok(stub.bodies[0] instanceof FormData, 'thumbnail branch should send FormData');
});
