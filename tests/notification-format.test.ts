// Remote Like/Announce notifications have no local `users` row, so the feed
// formats them from the actor URL instead of hiding them behind an empty line.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { setLocaleResolver } from '../src/lib/i18n.ts';
import { notificationSegments } from '../src/lib/notifications/format.ts';
import type { Notification } from '../src/lib/notifications/types.ts';

const strings = {
  en: JSON.parse(await readFile(new URL('../public/locales/en.json', import.meta.url), 'utf8')),
  ja: JSON.parse(await readFile(new URL('../public/locales/ja.json', import.meta.url), 'utf8')),
} as Record<'en' | 'ja', Record<string, string>>;

function useLocale(locale: 'en' | 'ja'): void {
  setLocaleResolver(() => ({ locale, strings: strings[locale], fallback: strings.en }));
}

after(() => setLocaleResolver(null));

function notification(type: Notification['type'], extra: Partial<Notification> = {}): Notification {
  return {
    id: 'notification-1',
    type,
    post_id: 'post-1',
    post_text_preview: null,
    read: false,
    created_at: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

function textOf(n: Notification): string {
  return notificationSegments(n)
    .map((segment) => segment.text)
    .join('');
}

test('remote Like notification falls back to the actor domain', () => {
  useLocale('en');
  assert.equal(
    textOf(notification('ap_like', { actor_id: 'https://remote.example/users/alice' })),
    'A user from remote.example liked your post',
  );
  useLocale('ja');
  assert.equal(
    textOf(notification('ap_like', { actor_id: 'https://remote.example/users/alice' })),
    'remote.example のユーザーが投稿にいいねしました',
  );
});

test('remote Announce notification falls back to the actor domain', () => {
  useLocale('en');
  assert.equal(
    textOf(notification('ap_announce', { actor_id: 'https://remote.example/users/alice' })),
    'A user from remote.example boosted your post',
  );
});

test('remote Follow notification uses cached actor data or the actor domain', () => {
  useLocale('en');
  assert.equal(
    textOf(
      notification('ap_follow', {
        actor_id: 'https://remote.example/users/alice',
        actor_data: JSON.stringify({ display_name: 'Alice', username: 'alice', domain: 'remote.example' }),
      }),
    ),
    'Alice from remote.example followed you',
  );
  assert.equal(
    textOf(notification('ap_follow', { actor_id: 'https://remote.example/users/alice' })),
    'A user from remote.example followed you',
  );
});

test('a local actor still renders the normal notification text', () => {
  useLocale('en');
  const actor = { username: 'alice', display_name: 'Alice', avatar_key: null };
  assert.equal(textOf(notification('ap_like', { actor })), '@alice (Alice) liked your post');
  assert.equal(textOf(notification('ap_announce', { actor })), '@alice (Alice) boosted your post');
});

test('both locales define the external notification keys', () => {
  const keys = [
    'notifications.follow_external',
    'notifications.follow_external_fallback',
    'notifications.boost_external',
    'notifications.like_external',
  ];
  for (const key of keys) {
    assert.ok(strings.en[key], `en.json is missing ${key}`);
    assert.ok(strings.ja[key], `ja.json is missing ${key}`);
    assert.ok(strings.en[key].includes('{domain}'), `en.json ${key} must interpolate the domain`);
    assert.ok(strings.ja[key].includes('{domain}'), `ja.json ${key} must interpolate the domain`);
  }
  assert.deepEqual(Object.keys(strings.en).sort(), Object.keys(strings.ja).sort(), 'ja/en keys must stay in sync');
});
