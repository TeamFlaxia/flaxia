// Shared mention/tag suggestion logic (src/lib/composer/mention-suggest.ts):
// token parsing at the caret and suggestion fetching/normalization used by
// both PostComposer and ReplyComposer.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { fetchMentionSuggestions, parseMentionToken } from '../src/lib/composer/mention-suggest.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(handler: (url: string) => { ok: boolean; body: unknown }): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const { ok, body } = handler(url);
    return { ok, json: async () => body } as Response;
  }) as typeof fetch;
  return urls;
}

describe('parseMentionToken', () => {
  it('parses a local user token at the caret', () => {
    assert.deepEqual(parseMentionToken('hello @ab'), { kind: 'user', query: 'ab', start: 6, length: 3 });
    assert.deepEqual(parseMentionToken('@'), { kind: 'user', query: '', start: 0, length: 1 });
  });

  it('parses a remote handle once a second @ appears', () => {
    assert.deepEqual(parseMentionToken('hi @alice@exa'), {
      kind: 'remote',
      username: 'alice',
      domain: 'exa',
      start: 3,
      length: 10,
    });
    assert.deepEqual(parseMentionToken('@alice@'), {
      kind: 'remote',
      username: 'alice',
      domain: '',
      start: 0,
      length: 7,
    });
  });

  it('parses a hashtag token', () => {
    assert.deepEqual(parseMentionToken('see #tag-1'), { kind: 'tag', query: 'tag-1', start: 4, length: 6 });
  });

  it('returns null when no token ends at the caret', () => {
    assert.equal(parseMentionToken('plain text'), null);
    assert.equal(parseMentionToken('after #tag '), null);
    assert.equal(parseMentionToken('trailing '), null);
  });
});

describe('fetchMentionSuggestions', () => {
  it('maps local user results', async () => {
    const urls = stubFetch(() => ({
      ok: true,
      body: { results: [{ username: 'alice', display_name: 'Alice A', avatar_key: 'k1' }] },
    }));
    const out = await fetchMentionSuggestions({ kind: 'user', query: 'al', start: 0, length: 3 });
    assert.match(urls[0], /\/api\/search\?type=users&q=al&limit=5/);
    assert.deepEqual(out, [
      {
        key: 'user:alice',
        kind: 'user',
        value: 'alice',
        display: 'Alice A',
        sub: '@alice',
        avatarKey: 'k1',
      },
    ]);
  });

  it('uses emptyUserQuery for a bare @ when provided', async () => {
    const urls = stubFetch(() => ({ ok: true, body: { results: [] } }));
    await fetchMentionSuggestions({ kind: 'user', query: '', start: 0, length: 1 }, { emptyUserQuery: 'a' });
    assert.match(urls[0], /q=a&/);
  });

  it('maps a remote lookup with the @-prefixed handle query', async () => {
    const urls = stubFetch(() => ({
      ok: true,
      body: { handle: '@bob@example.com', displayName: 'Bob', avatarUrl: 'https://example.com/a.png' },
    }));
    const out = await fetchMentionSuggestions({
      kind: 'remote',
      username: 'bob',
      domain: 'example.com',
      start: 0,
      length: 16,
    });
    assert.match(urls[0], /\/api\/remote\/lookup\?q=%40bob%40example\.com/);
    assert.deepEqual(out, [
      {
        key: 'remote:bob@example.com',
        kind: 'remote',
        value: 'bob@example.com',
        display: 'Bob',
        sub: '@bob@example.com',
        avatarUrl: 'https://example.com/a.png',
      },
    ]);
  });

  it('accepts both tag payload shapes and formats counts', async () => {
    stubFetch(() => ({ ok: true, body: [{ tag: 'flaxia', count: 1200 }] }));
    const fromArray = await fetchMentionSuggestions({ kind: 'tag', query: 'fl', start: 0, length: 3 });
    assert.deepEqual(fromArray, [{ key: 'tag:flaxia', kind: 'tag', value: 'flaxia', display: '#flaxia', sub: '1.2k' }]);

    stubFetch(() => ({ ok: true, body: { tags: [{ tag: 'games', count: 3 }] } }));
    const fromObject = await fetchMentionSuggestions({ kind: 'tag', query: 'ga', start: 0, length: 3 });
    assert.equal(fromObject[0]?.sub, '3');
  });

  it('returns [] on a non-OK response', async () => {
    stubFetch(() => ({ ok: false, body: {} }));
    const out = await fetchMentionSuggestions({ kind: 'tag', query: 'x', start: 0, length: 2 });
    assert.deepEqual(out, []);
  });
});
