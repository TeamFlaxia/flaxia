import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  publishDueScheduledPosts,
  publishScheduledPost,
  publishScheduledPostNow,
  type ScheduledPostsEnv,
} from '../functions/lib/scheduled-posts.ts';
import { MAX_SCHEDULE_AHEAD_MS, normalizeScheduledAt } from '../functions/lib/scheduled-time.ts';
import { createTestDatabase } from './helpers/d1.ts';

const NOW = Date.parse('2026-12-29T12:00:00.000Z');

describe('scheduledAt validation (unit)', () => {
  it('treats absent values as not scheduled', () => {
    assert.deepEqual(normalizeScheduledAt(undefined, NOW), { scheduledAt: null, error: null });
    assert.deepEqual(normalizeScheduledAt(null, NOW), { scheduledAt: null, error: null });
  });

  it('normalizes a valid future ISO datetime to UTC', () => {
    assert.deepEqual(normalizeScheduledAt('2026-12-30T09:30:00+09:00', NOW), {
      scheduledAt: '2026-12-30T00:30:00.000Z',
      error: null,
    });
    assert.deepEqual(normalizeScheduledAt('2026-12-30T00:30:00.000Z', NOW), {
      scheduledAt: '2026-12-30T00:30:00.000Z',
      error: null,
    });
  });

  it('rejects past, malformed, non-string, impossible calendar, and too-far values', () => {
    for (const value of [
      '2026-12-29T11:59:59.000Z',
      '2026-12-29T12:00:00.000Z',
      'not-a-date',
      '2026-12-30',
      '2026-12-30T09:30:00',
      '2026-02-30T12:00:00.000Z',
      '2026-13-01T12:00:00.000Z',
      123,
    ]) {
      const result = normalizeScheduledAt(value, NOW);
      assert.equal(result.scheduledAt, null, `expected rejection for ${String(value)}`);
      assert.ok(result.error, `expected an error for ${String(value)}`);
    }
    const tooFar = new Date(NOW + MAX_SCHEDULE_AHEAD_MS + 1000).toISOString();
    const result = normalizeScheduledAt(tooFar, NOW);
    assert.equal(result.scheduledAt, null);
    assert.ok(result.error);
  });
});

describe('scheduled post migration and publisher (unit)', () => {
  it('adds scheduled_at, its due index, and polls.image_key', async () => {
    const db = createTestDatabase();
    try {
      const postColumns = await db.prepare("SELECT name FROM pragma_table_info('posts')").all<{ name: string }>();
      assert.ok(postColumns.results.some((column) => column.name === 'scheduled_at'));
      const pollColumns = await db.prepare("SELECT name FROM pragma_table_info('polls')").all<{ name: string }>();
      assert.ok(pollColumns.results.some((column) => column.name === 'image_key'));
      const indexes = await db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_posts_scheduled_due'")
        .all<{ name: string }>();
      assert.equal(indexes.results.length, 1);
    } finally {
      db.close();
    }
  });

  it('publishes due rows once, keeps future rows, and enforces ownership on publish-now', async () => {
    const db = createTestDatabase();
    const env: ScheduledPostsEnv = {
      DB: db as unknown as ScheduledPostsEnv['DB'],
      BASE_URL: 'http://localhost:8788',
      CROWD_SCREENING_DISABLED: '1',
    };
    try {
      await db
        .prepare(
          `INSERT INTO users (id, email, password_hash, username, display_name, bio, created_at)
           VALUES ('u1', 'u1@test.com', '', 'u1', 'User One', '', '2026-01-01T00:00:00.000Z')`,
        )
        .run();
      await db
        .prepare(
          `INSERT INTO posts (id, user_id, username, text, hashtags, visibility, status, created_at, scheduled_at)
           VALUES ('due', 'u1', 'u1', 'due post', '[]', 'public', 'scheduled', '2026-01-01T00:00:00.000Z', '2026-12-29T11:00:00.000Z')`,
        )
        .run();
      await db
        .prepare(
          `INSERT INTO posts (id, user_id, username, text, hashtags, visibility, status, created_at, scheduled_at)
           VALUES ('future', 'u1', 'u1', 'future post', '[]', 'public', 'scheduled', '2026-01-01T00:00:00.000Z', '2026-12-30T11:00:00.000Z')`,
        )
        .run();

      const published = await publishDueScheduledPosts(env, '2026-12-29T12:00:00.000Z');
      assert.equal(published, 1);
      const dueRow = await db
        .prepare('SELECT status, created_at FROM posts WHERE id = ?')
        .bind('due')
        .first<{ status: string; created_at: string }>();
      assert.equal(dueRow?.status, 'published');
      assert.notEqual(dueRow?.created_at, '2026-01-01T00:00:00.000Z');
      const futureRow = await db
        .prepare('SELECT status FROM posts WHERE id = ?')
        .bind('future')
        .first<{ status: string }>();
      assert.equal(futureRow?.status, 'scheduled');

      // Already-published posts cannot be claimed again.
      assert.equal(await publishScheduledPostNow(env, 'due', 'u1'), false);
      // A different owner cannot publish the scheduled row.
      assert.equal(await publishScheduledPostNow(env, 'future', 'u2'), false);
      const stillScheduled = await db
        .prepare('SELECT status FROM posts WHERE id = ?')
        .bind('future')
        .first<{ status: string }>();
      assert.equal(stillScheduled?.status, 'scheduled');
      // The owner can publish it now.
      assert.equal(await publishScheduledPostNow(env, 'future', 'u1'), true);
      const publishedNow = await db
        .prepare('SELECT status FROM posts WHERE id = ?')
        .bind('future')
        .first<{ status: string }>();
      assert.equal(publishedNow?.status, 'published');
    } finally {
      db.close();
    }
  });

  it('does not claim a post rescheduled past the cutoff, while publish-now still publishes immediately', async () => {
    const db = createTestDatabase();
    const env: ScheduledPostsEnv = {
      DB: db as unknown as ScheduledPostsEnv['DB'],
      BASE_URL: 'http://localhost:8788',
      CROWD_SCREENING_DISABLED: '1',
    };
    try {
      await db
        .prepare(
          `INSERT INTO users (id, email, password_hash, username, display_name, bio, created_at)
           VALUES ('u1', 'u1@test.com', '', 'u1', 'User One', '', '2026-01-01T00:00:00.000Z')`,
        )
        .run();
      // The row was due at an earlier cutoff but has since been rescheduled into
      // the future, so a stale due-list claim must not publish it.
      await db
        .prepare(
          `INSERT INTO posts (id, user_id, username, text, hashtags, visibility, status, created_at, scheduled_at)
           VALUES ('rescheduled', 'u1', 'u1', 'rescheduled post', '[]', 'public', 'scheduled', '2026-01-01T00:00:00.000Z', '2026-12-30T11:00:00.000Z')`,
        )
        .run();

      assert.equal(
        await publishScheduledPost(env, 'rescheduled', undefined, '2026-12-29T12:00:00.000Z'),
        false,
        'a future scheduled_at must not be claimed by an earlier due cutoff',
      );
      const stillScheduled = await db
        .prepare('SELECT status FROM posts WHERE id = ?')
        .bind('rescheduled')
        .first<{ status: string }>();
      assert.equal(stillScheduled?.status, 'scheduled');

      // Immediate publishing ignores scheduled_at entirely.
      assert.equal(await publishScheduledPostNow(env, 'rescheduled', 'u1'), true);
      const publishedNow = await db
        .prepare('SELECT status FROM posts WHERE id = ?')
        .bind('rescheduled')
        .first<{ status: string }>();
      assert.equal(publishedNow?.status, 'published');
    } finally {
      db.close();
    }
  });
});
