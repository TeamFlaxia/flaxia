// Creator analytics: /api/me/analytics reports other users' play time on the
// games you made, never your own plays or plays on other creators' games.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { test } from 'node:test';
import { Hono } from 'hono';
import type { Bindings, Variables } from '../functions/api/types.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        specifier.startsWith('.')
      ) {
        return nextResolve(`${specifier.replace(/\.js$/, '')}.ts`, context);
      }
      throw error;
    }
  },
});
const { default: engagement } = await import('../functions/api/routes/engagement.ts');

const ME = 'creator';
const PLAYER = 'player';
const THIRD = 'third';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE posts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, text TEXT, game_description TEXT);
    CREATE TABLE user_game_plays (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      post_id TEXT NOT NULL,
      dwell_ms INTEGER NOT NULL DEFAULT 0,
      is_fullscreen INTEGER NOT NULL DEFAULT 0,
      game_type TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'arcade',
      created_at TEXT NOT NULL
    );
    CREATE TABLE engagement_events (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      target_id TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      variant TEXT NOT NULL DEFAULT 'control',
      created_at TEXT NOT NULL
    );
  `);
  const db = {
    prepare(sql: string) {
      const statement = {
        values: [] as SQLInputValue[],
        bind(...values: SQLInputValue[]) {
          this.values = values;
          return this;
        },
        async all() {
          return { success: true, results: sqlite.prepare(sql).all(...this.values) };
        },
      };
      return statement;
    },
  } as unknown as D1Database;
  return { sqlite, db };
}

function appFor(db: D1Database, userId: string | null) {
  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', userId === null ? null : ({ id: userId } as Variables['user']));
    await next();
  });
  app.route('/', engagement);
  return { request: (path: string) => app.request(path, {}, { DB: db } as Bindings) };
}

interface CreatorGame {
  postId: string;
  title: string;
  gamePlayMs: number;
  gamePlays: number;
  series: number[];
}

interface CreatorAnalytics {
  days: number;
  summary: { gamePlayMs: number; gamePlays: number };
  series: Array<{ date: string; gamePlayMs: number; gamePlays: number }>;
  games: CreatorGame[];
}

function recentIso(offsetMs = 0): string {
  return new Date(Date.now() - offsetMs).toISOString();
}

test('creator play time counts only other users on games the creator made', async () => {
  const { sqlite, db } = fixture();
  try {
    sqlite.exec(`
      INSERT INTO posts (id, user_id) VALUES ('my-game', '${ME}'), ('player-game', '${PLAYER}');
      INSERT INTO user_game_plays (id, user_id, post_id, dwell_ms, created_at) VALUES
        ('own-play', '${ME}', 'my-game', 999999, '${recentIso()}'),
        ('player-play', '${PLAYER}', 'my-game', 120000, '${recentIso(60_000)}'),
        ('third-play', '${THIRD}', 'my-game', 60000, '${recentIso(120_000)}'),
        ('player-own-game', '${PLAYER}', 'player-game', 500000, '${recentIso()}'),
        ('old-play', '${PLAYER}', 'my-game', 700000, '${recentIso(10 * 86_400_000)}');
    `);
    const response = await appFor(db, ME).request('/me/analytics?range=7d');
    assert.equal(response.status, 200);
    const data = (await response.json()) as CreatorAnalytics;

    assert.equal(data.days, 7);
    assert.equal(data.series.length, 7, 'the series is zero-filled for every day');
    assert.equal(data.summary.gamePlayMs, 180000);
    assert.equal(data.summary.gamePlays, 2);
    assert.equal(
      data.series.reduce((total, day) => total + day.gamePlayMs, 0),
      180000,
      'the daily series sums to the summary',
    );
    assert.equal(data.series.at(-1)?.date, new Date().toISOString().slice(0, 10));
  } finally {
    sqlite.close();
  }
});

test('per-game series are creator-scoped, titled, and aligned with the daily series', async () => {
  const { sqlite, db } = fixture();
  try {
    sqlite.exec(`
      INSERT INTO posts (id, user_id, text, game_description) VALUES
        ('game-a', '${ME}', 'A text', 'Alpha'),
        ('game-b', '${ME}', 'Beta text', ''),
        ('game-c', '${PLAYER}', 'Not mine', 'Gamma');
      INSERT INTO user_game_plays (id, user_id, post_id, dwell_ms, created_at) VALUES
        ('a1', '${PLAYER}', 'game-a', 30000, '${recentIso(60_000)}'),
        ('a2', '${THIRD}', 'game-a', 20000, '${recentIso(120_000)}'),
        ('b1', '${PLAYER}', 'game-b', 10000, '${recentIso(60_000)}'),
        ('c1', '${PLAYER}', 'game-c', 90000, '${recentIso(60_000)}'),
        ('own', '${ME}', 'game-a', 90000, '${recentIso(60_000)}');
    `);
    const response = await appFor(db, ME).request('/me/analytics?range=7d');
    assert.equal(response.status, 200);
    const data = (await response.json()) as CreatorAnalytics;

    assert.deepEqual(
      data.games.map((game) => [game.postId, game.title, game.gamePlayMs, game.gamePlays]),
      [
        ['game-a', 'Alpha', 50000, 2],
        ['game-b', 'Beta text', 10000, 1],
      ],
      'only the creator games appear, ranked by play time, with a text-title fallback',
    );
    for (const game of data.games) {
      assert.equal(game.series.length, data.series.length, 'each game series matches the daily axis');
      assert.equal(
        game.series.reduce((total, value) => total + value, 0),
        game.gamePlayMs,
        'the per-game series sums to its total',
      );
    }
  } finally {
    sqlite.close();
  }
});

test('a player does not inherit plays on other creators games, including their own plays', async () => {
  const { sqlite, db } = fixture();
  try {
    sqlite.exec(`
      INSERT INTO posts (id, user_id) VALUES ('my-game', '${ME}'), ('player-game', '${PLAYER}');
      INSERT INTO user_game_plays (id, user_id, post_id, dwell_ms, created_at) VALUES
        ('other-on-my-game', '${THIRD}', 'my-game', 120000, '${recentIso()}'),
        ('player-on-own-game', '${PLAYER}', 'player-game', 500000, '${recentIso()}');
    `);
    const response = await appFor(db, PLAYER).request('/me/analytics?range=30d');
    assert.equal(response.status, 200);
    const data = (await response.json()) as CreatorAnalytics;
    assert.equal(data.summary.gamePlayMs, 0);
    assert.equal(data.summary.gamePlays, 0);
    assert.equal(data.series.length, 30);
  } finally {
    sqlite.close();
  }
});

test('anonymous callers cannot read creator analytics', async () => {
  const { sqlite, db } = fixture();
  try {
    const response = await appFor(db, null).request('/me/analytics');
    assert.equal(response.status, 401);
  } finally {
    sqlite.close();
  }
});
