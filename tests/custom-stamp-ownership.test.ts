import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { beforeEach, describe, it } from 'node:test';
import type { Db } from '../functions/lib/ports/index.ts';
import { createTestDatabase, type TestDatabase } from './helpers/d1.ts';

// Route/helper modules use extensionless relative imports for the Worker
// bundler; Node needs the same resolver shim the other API tests use.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        specifier.startsWith('.') &&
        !/\.[a-z]+$/i.test(specifier)
      ) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});

const customStamps = await import('../functions/lib/custom-stamps.ts');
const feedEnrichment = await import('../functions/api/feed-enrichment.ts');
const userHelpers = await import('../functions/api/routes/users/helpers.ts');

const NOW = '2026-01-01T00:00:00.000Z';

async function seedFixture(db: TestDatabase): Promise<void> {
  for (const [id, username] of [
    ['u1', 'owner'],
    ['u2', 'other'],
  ] as const) {
    await db
      .prepare(
        `INSERT INTO users (id, email, password_hash, username, display_name, bio, created_at)
         VALUES (?, ?, '', ?, ?, '', ?)`,
      )
      .bind(id, `${id}@test.com`, username, username, NOW)
      .run();
  }

  for (const [id, userId, name, imageKey] of [
    ['s-own', 'u1', ':own:', 'stamp/u1/own.png'],
    ['s-two', 'u2', ':two_only:', 'stamp/u2/two.png'],
    ['s-shared-u1', 'u1', ':shared:', 'stamp/u1/shared.png'],
    ['s-shared-u2', 'u2', ':shared:', 'stamp/u2/shared.png'],
  ] as const) {
    await db
      .prepare('INSERT INTO custom_stamps (id, user_id, name, image_key) VALUES (?, ?, ?, ?)')
      .bind(id, userId, name, imageKey)
      .run();
  }

  for (const postId of ['p-own', 'p-foreign', 'p-mixed', 'p-collision', 'p-emoji', 'p-unknown']) {
    await db
      .prepare(
        `INSERT INTO posts (id, user_id, username, text, hashtags, mentions, status, visibility, created_at)
         VALUES (?, 'u1', 'owner', ?, '[]', '[]', 'published', 'public', ?)`,
      )
      .bind(postId, `post ${postId}`, NOW)
      .run();
  }

  for (const [postId, userId, emoji] of [
    ['p-own', 'u1', ':own:'],
    ['p-foreign', 'u2', ':own:'],
    ['p-mixed', 'u1', ':own:'],
    ['p-mixed', 'u2', ':own:'],
    ['p-collision', 'u1', ':shared:'],
    ['p-collision', 'u2', ':shared:'],
    ['p-emoji', 'u1', '🔥'],
    ['p-unknown', 'u2', ':nobody:'],
  ] as const) {
    await db
      .prepare('INSERT INTO reactions (post_id, user_id, emoji) VALUES (?, ?, ?)')
      .bind(postId, userId, emoji)
      .run();
  }
}

function postIds(): string[] {
  return ['p-own', 'p-foreign', 'p-mixed', 'p-collision', 'p-emoji', 'p-unknown'];
}

describe('custom stamp token helpers', () => {
  let db: TestDatabase;
  beforeEach(async () => {
    db = createTestDatabase();
    await seedFixture(db);
  });

  it('extracts unique full :name: tokens bounded by the client regex', () => {
    assert.deepEqual(customStamps.extractCustomStampTokens('hi :alpha: :alpha: :beta-2: :gamma_3: and :not valid:'), [
      ':alpha:',
      ':beta-2:',
      ':gamma_3:',
    ]);
    assert.deepEqual(customStamps.extractCustomStampTokens('no tokens here'), []);
  });

  it('flags only tokens owned exclusively by another user; unknown tokens stay plain text', () => {
    return (async () => {
      const text = 'x :own: :two_only: :shared: :nobody:';
      assert.deepEqual(await customStamps.foreignCustomStampTokens(db as unknown as Db, 'u2', text), [':own:']);
      assert.deepEqual(await customStamps.foreignCustomStampTokens(db as unknown as Db, 'u1', text), [':two_only:']);
    })();
  });

  it('validates reaction emoji shape and custom stamp ownership', async () => {
    const d1 = db as unknown as Db;
    assert.deepEqual(await customStamps.reactionEmojiError(d1, 'u2', ':own:'), {
      status: 403,
      error: 'Custom stamp is not yours',
    });
    assert.equal(await customStamps.reactionEmojiError(d1, 'u2', ':two_only:'), null);
    assert.equal(await customStamps.reactionEmojiError(d1, 'u2', ':shared:'), null);
    assert.equal(await customStamps.reactionEmojiError(d1, 'u2', ':blobcat:'), null);
    assert.equal(await customStamps.reactionEmojiError(d1, 'u2', '🔥'), null);
    const invalidText = await customStamps.reactionEmojiError(d1, 'u2', 'hello world');
    assert.equal(invalidText?.status, 400);
    assert.match(invalidText?.error ?? '', /Invalid emoji/);
    const tooLong = await customStamps.reactionEmojiError(d1, 'u2', 'x'.repeat(33));
    assert.equal(tooLong?.status, 400);
  });
});

describe('feed reaction enrichment ownership', () => {
  let db: TestDatabase;
  beforeEach(async () => {
    db = createTestDatabase();
    await seedFixture(db);
  });

  const implementations = [
    ['feed-enrichment', feedEnrichment.enrichPostsWithReactions],
    ['users/helpers', userHelpers.enrichPostsWithReactions],
  ] as const;

  for (const [label, enrich] of implementations) {
    it(`${label}: resolves stamp_url only when every reaction is an owned single stamp`, async () => {
      const posts = postIds().map((id) => ({ id })) as Array<Record<string, unknown>>;
      await enrich(posts as never, db as unknown as Db, 'u1');
      const byId = new Map(
        posts.map((post) => [String(post.id), (post.reactions ?? []) as Array<Record<string, unknown>>]),
      );

      const own = byId.get('p-own')?.find((r) => r.emoji === ':own:');
      assert.deepEqual(own, {
        emoji: ':own:',
        count: 1,
        reacted: true,
        stamp_url: '/api/images/stamp/u1/own.png',
      });

      const foreign = byId.get('p-foreign')?.find((r) => r.emoji === ':own:');
      assert.deepEqual(foreign, { emoji: ':own:', count: 1, reacted: false });
      assert.equal('stamp_url' in (foreign ?? {}), false);

      const mixed = byId.get('p-mixed')?.find((r) => r.emoji === ':own:');
      assert.deepEqual(mixed, { emoji: ':own:', count: 2, reacted: true });
      assert.equal('stamp_url' in (mixed ?? {}), false);

      const collision = byId.get('p-collision')?.find((r) => r.emoji === ':shared:');
      assert.deepEqual(collision, { emoji: ':shared:', count: 2, reacted: true });
      assert.equal('stamp_url' in (collision ?? {}), false);

      assert.deepEqual(byId.get('p-emoji'), [{ emoji: '🔥', count: 1, reacted: true }]);
      const unknown = byId.get('p-unknown')?.find((r) => r.emoji === ':nobody:');
      assert.deepEqual(unknown, { emoji: ':nobody:', count: 1, reacted: false });
      assert.equal('stamp_url' in (unknown ?? {}), false);
    });
  }
});
