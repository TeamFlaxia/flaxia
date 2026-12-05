import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { ENGAGEMENT_FORMULA } from '../functions/lib/recommendation-candidates.ts';

// The For You score must reward actual reading time, not just reaction counts.
// This runs the production formula against a minimal SQLite schema.
describe('dwell-aware engagement score', () => {
  it('ranks a post with recent reading time above an identical post without it', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE posts (
        id TEXT PRIMARY KEY, engagement_hotness REAL, fresh_count INTEGER,
        reply_count INTEGER, bookmark_count INTEGER, created_at TEXT
      );
      CREATE TABLE engagement_events (
        target_id TEXT, kind TEXT, duration_ms INTEGER, created_at TEXT
      );
      CREATE TABLE arcade_events (
        post_id TEXT, dwell_ms INTEGER, created_at TEXT
      );
      INSERT INTO posts VALUES ('quiet', 1, 0, 0, 0, '2026-12-01T00:00:00.000Z');
      INSERT INTO posts VALUES ('read', 1, 0, 0, 0, '2026-12-01T00:00:00.000Z');
      INSERT INTO engagement_events VALUES ('read', 'post_view', 60000, '2026-12-05T00:00:00.000Z');
    `);

    const asOfUnixSeconds = Math.floor(Date.parse('2026-12-05T00:00:00.000Z') / 1000);
    const rows = db
      .prepare(`SELECT id, (${ENGAGEMENT_FORMULA}) AS score FROM posts p ORDER BY score DESC`)
      .all(asOfUnixSeconds) as Array<{ id: string; score: number }>;

    assert.equal(rows[0]?.id, 'read');
    assert.ok(Number(rows[0]?.score) > Number(rows[1]?.score));
  });

  it('also counts game dwell attached to the post', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE posts (
        id TEXT PRIMARY KEY, engagement_hotness REAL, fresh_count INTEGER,
        reply_count INTEGER, bookmark_count INTEGER, created_at TEXT
      );
      CREATE TABLE engagement_events (
        target_id TEXT, kind TEXT, duration_ms INTEGER, created_at TEXT
      );
      CREATE TABLE arcade_events (
        post_id TEXT, dwell_ms INTEGER, created_at TEXT
      );
      INSERT INTO posts VALUES ('quiet', 1, 0, 0, 0, '2026-12-01T00:00:00.000Z');
      INSERT INTO posts VALUES ('played', 1, 0, 0, 0, '2026-12-01T00:00:00.000Z');
      INSERT INTO arcade_events VALUES ('played', 90000, '2026-12-05T00:00:00.000Z');
    `);

    const asOfUnixSeconds = Math.floor(Date.parse('2026-12-05T00:00:00.000Z') / 1000);
    const rows = db
      .prepare(`SELECT id, (${ENGAGEMENT_FORMULA}) AS score FROM posts p ORDER BY score DESC`)
      .all(asOfUnixSeconds) as Array<{ id: string; score: number }>;

    assert.equal(rows[0]?.id, 'played');
    assert.ok(Number(rows[0]?.score) > Number(rows[1]?.score));
  });
});
