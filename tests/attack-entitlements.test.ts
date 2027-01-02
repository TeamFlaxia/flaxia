import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { BASE_URL, resetDb, seedUserAndLogin } from './helpers/setup.ts';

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

async function commitPost(cookie: string, text: string): Promise<Response> {
  const postId = await preparePost(cookie);
  return fetch(`${BASE_URL}/api/posts/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ postId, text }),
  });
}

async function createTitle(id: string): Promise<void> {
  const res = await fetch(`${BASE_URL}/api/test/title`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      icon: '/icons/badge-96.png',
      name: 'Attack Fixture',
      name_ja: '攻撃テスト',
      description: 'Attack fixture title.',
      description_ja: '攻撃テスト称号。',
      sort_order: 99,
    }),
  });
  assert.equal(res.status, 201, `create title failed: ${await res.clone().text()}`);
}

describe('server-side entitlement enforcement against hacked clients', () => {
  beforeEach(resetDb);

  it('blocks free users from colored post text on create and commit', async () => {
    const { cookie } = await seedUserAndLogin('attack-colors');

    const legacy = await fetch(`${BASE_URL}/api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ text: '{red}hacked{/red}' }),
    });
    assert.equal(legacy.status, 403);
    assert.equal(((await legacy.json()) as { error: string }).error, 'flaxia_plus_required');

    const committed = await commitPost(cookie, '{red}hacked{/red}');
    assert.equal(committed.status, 403);
    assert.equal(((await committed.json()) as { error: string }).error, 'flaxia_plus_required');
  });

  it('blocks free users from setting name_color via PATCH /api/users/me', async () => {
    const { cookie } = await seedUserAndLogin('attack-name-color');
    const res = await fetch(`${BASE_URL}/api/users/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name_color: '#ff0000' }),
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { error?: string; code?: string };
    assert.match(body.error ?? '', /Flaxia\+/i);
  });

  it('blocks equipping a title the user does not own via PATCH /api/users/me', async () => {
    const { cookie } = await seedUserAndLogin('attack-title');
    await createTitle('attack_fixture_title');

    const res = await fetch(`${BASE_URL}/api/users/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ equipped_title_id: 'attack_fixture_title' }),
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { error?: string };
    assert.match(body.error ?? '', /not owned/i);
  });
});
