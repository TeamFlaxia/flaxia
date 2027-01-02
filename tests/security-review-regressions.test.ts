import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Bindings, Variables } from '../functions/api/types.ts';

// The route modules use Vite/Workers-style extensionless TypeScript imports.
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
const { default: games } = await import('../functions/api/routes/games.ts');
const { default: posts } = await import('../functions/api/routes/posts.ts');
const { default: recommendations } = await import('../functions/api/routes/recommendations.ts');

// Execute route SQL in SQLite, with D1's 100-bound-parameter limit enforced.
// No live server or external services are needed for these regressions.
function fixture(authenticated = true) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, username TEXT, display_name TEXT, avatar_key TEXT,
      badge_type TEXT, name_color TEXT, language TEXT, trust_score REAL DEFAULT 1.0,
      repetition_score REAL DEFAULT 0.0, trust_updated_at TEXT, equipped_title_id TEXT
    );
    INSERT INTO users (id, username, display_name) VALUES ('owner', 'owner', 'Owner');
    CREATE TABLE titles (
      id TEXT PRIMARY KEY, icon TEXT, name TEXT, name_ja TEXT,
      description TEXT, description_ja TEXT
    );
    CREATE TABLE posts (
      id TEXT PRIMARY KEY, user_id TEXT, username TEXT, text TEXT DEFAULT '',
      hashtags TEXT DEFAULT '[]', mentions TEXT DEFAULT '[]', gif_key TEXT,
      payload_key TEXT, swf_key TEXT, thumbnail_key TEXT, quoted_post_id TEXT,
      engagement_hotness REAL, status TEXT DEFAULT 'published', hidden INTEGER DEFAULT 0,
      game_description TEXT, game_title TEXT, fresh_count INTEGER DEFAULT 0, reload_count INTEGER DEFAULT 0,
      bookmark_count INTEGER DEFAULT 0,
      reply_count INTEGER DEFAULT 0, impressions INTEGER DEFAULT 0, parent_id TEXT,
      root_id TEXT, depth INTEGER DEFAULT 0, edited_at TEXT, actor_id TEXT,
      ap_object_id TEXT,
      visibility TEXT NOT NULL DEFAULT 'public',
      visibility_root_author_id TEXT,
      scheduled_at TEXT,
      created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    -- Recommendation queries LEFT JOIN the federated popularity pool (migration 0151).
    CREATE TABLE ap_pool_metrics (
      post_id TEXT PRIMARY KEY, instance TEXT, favourites INTEGER DEFAULT 0,
      reblogs INTEGER DEFAULT 0, score REAL DEFAULT 0, fetched_at TEXT
    );
    CREATE INDEX idx_ap_pool_score ON ap_pool_metrics(score DESC);
    CREATE INDEX idx_ap_pool_fetched ON ap_pool_metrics(fetched_at);
    CREATE INDEX idx_ap_pool_instance ON ap_pool_metrics(instance);
    CREATE TABLE post_attachments (post_id TEXT, r2_key TEXT, kind TEXT, position INTEGER);
    CREATE TABLE reactions (post_id TEXT, user_id TEXT, emoji TEXT);
    CREATE TABLE custom_stamps (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, image_key TEXT NOT NULL,
      created_at TEXT
    );
    CREATE TABLE arcade_events (
      id TEXT PRIMARY KEY, user_id TEXT, post_id TEXT, session_id TEXT, position INTEGER,
      event_type TEXT, dwell_ms INTEGER, swipe_velocity REAL, did_skip INTEGER,
      is_fullscreen INTEGER, game_type TEXT, created_at TEXT
    );
    CREATE TABLE engagement_events (
      id TEXT PRIMARY KEY, user_id TEXT, kind TEXT, target_id TEXT, duration_ms INTEGER,
      variant TEXT, created_at TEXT
    );
    CREATE TABLE user_game_plays (
      id TEXT PRIMARY KEY, user_id TEXT, post_id TEXT, dwell_ms INTEGER,
      is_fullscreen INTEGER, game_type TEXT, source TEXT, created_at TEXT
    );
    CREATE TABLE post_embeddings (post_id TEXT PRIMARY KEY, embedding TEXT, created_at TEXT);
    CREATE TABLE follows (follower_id TEXT, followee_id TEXT);
    -- visibilityFilter authorizes private remote posts through ap_following.
    CREATE TABLE ap_following (
      id TEXT PRIMARY KEY, local_user_id TEXT NOT NULL, target_actor_url TEXT NOT NULL,
      target_inbox_url TEXT NOT NULL, target_username TEXT, target_domain TEXT,
      remote_actor_json TEXT, status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(local_user_id, target_actor_url)
    );
    CREATE TABLE blocks (blocker_id TEXT, blocked_id TEXT);
    CREATE TABLE freshs (user_id TEXT, post_id TEXT, created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
    CREATE TABLE bookmarks (user_id TEXT, post_id TEXT, created_at TEXT);
    CREATE TABLE shares (user_id TEXT, post_id TEXT, created_at TEXT);
    CREATE TABLE user_post_impressions (user_id TEXT, post_id TEXT, last_seen_at TEXT);
    CREATE TABLE polls (id TEXT, post_id TEXT, question TEXT, multiple_choice INTEGER, ends_at TEXT, image_key TEXT, ended_notified INTEGER DEFAULT 0);
  `);
  const validationQueries: SQLInputValue[][] = [];
  const validationIdBinds: SQLInputValue[][] = [];
  function statement(sql: string, values: SQLInputValue[] = []) {
    return {
      bind(...bound: SQLInputValue[]) {
        assert.ok(bound.length <= 100, `D1 bind limit exceeded: ${bound.length}`);
        return statement(sql, bound);
      },
      async first() {
        return sqlite.prepare(sql).get(...values) ?? null;
      },
      async all() {
        if (/^SELECT (?:p\.)?id FROM posts(?: p)? WHERE (?:p\.)?id IN/.test(sql)) {
          validationQueries.push(values);
          // The remaining binds are viewer/visibility params, not candidate ids.
          const inStart = sql.indexOf('IN (');
          const inEnd = sql.indexOf(')', inStart);
          const idBindCount = (sql.slice(inStart, inEnd).match(/\?/g) ?? []).length;
          validationIdBinds.push(values.slice(0, idBindCount));
        }
        return { success: true, results: sqlite.prepare(sql).all(...values) };
      },
      async run() {
        const result = sqlite.prepare(sql).run(...values);
        return { success: true, meta: { changes: Number(result.changes) } };
      },
    };
  }
  const db = {
    prepare: statement,
    async batch(statements: Array<ReturnType<typeof statement>>) {
      return Promise.all(statements.map((query) => query.run()));
    },
  } as unknown as D1Database;
  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.use('*', async (c, next) => {
    if (authenticated) {
      c.set('user', { id: 'owner', username: 'owner', display_name: 'Owner' } as Variables['user']);
    }
    await next();
  });
  app.route('/', posts);
  app.route('/', games);
  app.route('/', recommendations);
  const deletedKeys: string[] = [];
  const env = {
    DB: db,
    BASE_URL: 'http://localhost:8788',
    BUCKET: {
      async delete(key: string) {
        deletedKeys.push(key);
      },
    },
  } as unknown as Bindings;
  async function request(path: string, body: unknown, method = 'POST') {
    return app.request(
      path,
      {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body),
      },
      env,
    );
  }
  return { sqlite, db, validationQueries, validationIdBinds, deletedKeys, request };
}

describe('recommended feed D1 bind-limit regressions', () => {
  for (const [authenticated, limit] of [
    [false, 50],
    [true, 20],
    [true, 50],
  ] as const) {
    it(`paginates recent and older recommendations without suppressing seen or freshed posts (authenticated=${authenticated})`, async () => {
      const { sqlite, request } = fixture(authenticated);
      try {
        const insert = sqlite.prepare(
          'INSERT INTO posts (id, user_id, text, engagement_hotness, created_at) VALUES (?, ?, ?, ?, ?)',
        );
        const recent = new Date().toISOString();
        const oldFresh = new Date(Date.now() - 15 * 86400_000).toISOString();
        const old = new Date(Date.now() - 30 * 86400_000).toISOString();
        for (let i = 0; i < 120; i++) {
          insert.run(`recent-${i}`, `author-${i}`, 'A recent recommendation', 1, recent);
          insert.run(`popular-${i}`, `author-${i}`, 'An older popular recommendation', 100000, old);
        }
        sqlite
          .prepare('INSERT INTO freshs (user_id, post_id, created_at) VALUES (?, ?, ?)')
          .run('owner', 'recent-0', recent);
        sqlite
          .prepare('INSERT INTO freshs (user_id, post_id, created_at) VALUES (?, ?, ?)')
          .run('owner', 'recent-3', oldFresh);
        sqlite.exec(`
          INSERT INTO user_post_impressions VALUES ('owner', 'recent-1', '${recent}');
          INSERT INTO blocks VALUES ('owner', 'author-2');
        `);
        const firstResponse = await request(`/posts/recommended?limit=${limit}`, undefined, 'GET');
        assert.equal(firstResponse.status, 200, await firstResponse.clone().text());
        const body = (await firstResponse.json()) as {
          posts: Array<{ id: string; user_id: string; score?: number }>;
          next_cursor: string | null;
        };
        assert.equal(body.posts.length, limit);
        assert.equal(new Set(body.posts.map((post) => post.id)).size, limit);
        assert.ok(body.next_cursor);

        const posts = [...body.posts];
        let cursor = body.next_cursor;
        const pagination = [cursor];
        for (let page = 0; page < 8 && cursor; page++) {
          const response = await request(
            `/posts/recommended?limit=${limit}&cursor=${encodeURIComponent(cursor)}`,
            undefined,
            'GET',
          );
          assert.equal(response.status, 200, await response.clone().text());
          const nextPage = (await response.json()) as {
            posts: Array<{ id: string; user_id: string; score?: number }>;
            next_cursor: string | null;
          };
          posts.push(...nextPage.posts);
          cursor = nextPage.next_cursor;
          pagination.push(cursor);
        }

        assert.equal(new Set(posts.map((post) => post.id)).size, posts.length, 'every archive page must advance');
        assert.ok(
          posts.some((post) => post.id.startsWith('popular-')),
          JSON.stringify(pagination),
        );
        if (authenticated) {
          assert.ok(posts.some((post) => post.id === 'recent-0'));
          assert.ok(posts.some((post) => post.id === 'recent-3'));
          assert.ok(posts.some((post) => post.id === 'recent-1'));
          assert.ok(posts.every((post) => post.user_id !== 'author-2'));
          const scores = new Map(posts.map((post) => [post.id, post.score]));
          assert.ok((scores.get('recent-0') ?? 1) < (scores.get('recent-4') ?? 0));
          assert.ok((scores.get('recent-1') ?? 1) < (scores.get('recent-4') ?? 0));
        }
      } finally {
        sqlite.close();
      }
    });
  }

  it('does not repeat candidates when existing engagement changes between pages', async () => {
    const { sqlite, request } = fixture(false);
    try {
      const insert = sqlite.prepare('INSERT INTO posts (id, user_id, text, engagement_hotness) VALUES (?, ?, ?, ?)');
      for (let i = 0; i < 30; i++) insert.run(`rank-${i}`, `author-${i}`, `Unique ${i}`, i < 10 ? 10000 : 1);
      const response = await request('/posts/recommended?limit=10', undefined, 'GET');
      assert.equal(response.status, 200);
      const first = (await response.json()) as { posts: Array<{ id: string }>; next_cursor: string };
      assert.equal(first.posts.length, 10);
      // Previously delivered posts drop below their old score cursor. They
      // must still be excluded, while unsent posts remain eligible.
      for (const post of first.posts)
        sqlite.prepare('UPDATE posts SET engagement_hotness = 0 WHERE id = ?').run(post.id);
      const secondResponse = await request(
        `/posts/recommended?limit=10&cursor=${encodeURIComponent(first.next_cursor)}`,
        undefined,
        'GET',
      );
      assert.equal(secondResponse.status, 200);
      const second = (await secondResponse.json()) as { posts: Array<{ id: string }> };
      assert.equal(second.posts.length, 10);
      const ids = new Set(first.posts.map((post) => post.id));
      assert.ok(second.posts.every((post) => !ids.has(post.id)));
      const invalid = await request('/posts/recommended?cursor=1,date,id,1e100', undefined, 'GET');
      assert.equal(invalid.status, 400);
    } finally {
      sqlite.close();
    }
  });

  it('returns public candidate vectors and base scores for client-side ranking', async () => {
    const { sqlite, request } = fixture();
    try {
      const insert = sqlite.prepare(
        'INSERT INTO posts (id, user_id, text, engagement_hotness, created_at) VALUES (?, ?, ?, ?, ?)',
      );
      const insertEmbedding = sqlite.prepare('INSERT INTO post_embeddings (post_id, embedding) VALUES (?, ?)');
      const vector = JSON.stringify(Array.from({ length: 768 }, (_, index) => (index === 0 ? 1 : 0)));
      const now = new Date().toISOString();
      for (let i = 0; i < 3; i++) {
        insert.run(`candidate-${i}`, `author-${i}`, `Candidate ${i}`, 10 - i, now);
        insertEmbedding.run(`candidate-${i}`, vector);
      }

      const response = await request('/posts/recommended?client_rank=1&include_vectors=1&limit=5', undefined, 'GET');
      assert.equal(response.status, 200, await response.clone().text());
      const body = (await response.json()) as {
        posts: Array<{ id: string }>;
        vectors?: Record<string, { scale?: number; data?: string }>;
        vector_meta?: { dim?: number; encoding?: string };
        base_scores?: Record<string, number>;
      };
      assert.equal(body.posts.length, 3);
      assert.equal(body.vector_meta?.dim, 768);
      assert.equal(body.vector_meta?.encoding, 'int8');
      assert.equal(Object.keys(body.vectors || {}).length, 3);
      assert.ok(body.posts.every((post) => typeof body.base_scores?.[post.id] === 'number'));
    } finally {
      sqlite.close();
    }
  });

  it('returns more than 100 profile sources without a plaintext preference vector', async () => {
    const { sqlite, request } = fixture();
    try {
      const insertPost = sqlite.prepare('INSERT INTO posts (id, user_id, parent_id) VALUES (?, ?, ?)');
      const insertEmbedding = sqlite.prepare('INSERT INTO post_embeddings (post_id, embedding) VALUES (?, ?)');
      const vector = JSON.stringify(Array.from({ length: 768 }, (_, index) => Number(index === 0)));
      for (let i = 0; i < 120; i++) {
        const id = `history-${i}`;
        insertPost.run(id, 'author', null);
        insertEmbedding.run(id, vector);
        if (i < 40) sqlite.prepare('INSERT INTO freshs (user_id, post_id) VALUES (?, ?)').run('owner', id);
        else if (i < 70) sqlite.prepare('INSERT INTO bookmarks (user_id, post_id) VALUES (?, ?)').run('owner', id);
        else if (i < 100) insertPost.run(`reply-${i}`, 'owner', id);
        else sqlite.prepare('INSERT INTO shares (user_id, post_id) VALUES (?, ?)').run('owner', id);
      }

      const response = await request('/recommendations/profile-sources', undefined, 'GET');
      assert.equal(response.status, 200, await response.clone().text());
      const body = (await response.json()) as {
        sources?: Array<{ post_id: string; vector?: { scale?: number; data?: string } }>;
        vector?: unknown;
      };
      assert.equal(body.sources?.length, 120);
      assert.equal(body.vector, undefined);
      assert.ok(
        body.sources?.every(
          (source) => typeof source.vector?.scale === 'number' && typeof source.vector?.data === 'string',
        ),
      );
    } finally {
      sqlite.close();
    }
  });

  it('counts impressions as a view signal in the AI preference sources', async () => {
    const { sqlite, request } = fixture();
    try {
      const vector = JSON.stringify(Array.from({ length: 768 }, (_, index) => Number(index === 0)));
      sqlite.prepare('INSERT INTO posts (id, user_id) VALUES (?, ?)').run('viewed-post', 'author');
      sqlite.prepare('INSERT INTO post_embeddings (post_id, embedding) VALUES (?, ?)').run('viewed-post', vector);
      sqlite
        .prepare('INSERT INTO user_post_impressions (user_id, post_id, last_seen_at) VALUES (?, ?, ?)')
        .run('owner', 'viewed-post', new Date().toISOString());

      const response = await request('/recommendations/profile-sources', undefined, 'GET');
      assert.equal(response.status, 200, await response.clone().text());
      const body = (await response.json()) as {
        sources?: Array<{ post_id: string; kind?: string }>;
      };
      assert.ok(
        body.sources?.some((source) => source.post_id === 'viewed-post' && source.kind === 'view'),
        'a viewed post must feed the personal interest vector',
      );
    } finally {
      sqlite.close();
    }
  });
});

describe('legacy media ownership regressions', () => {
  it('refuses to recreate a media post if cleanup removes its preparation during commit', async () => {
    const { sqlite, db, request } = fixture();
    try {
      const id = crypto.randomUUID();
      const key = `gif/${id}.png`;
      sqlite
        .prepare('INSERT INTO posts (id, user_id, gif_key, status) VALUES (?, ?, ?, ?)')
        .run(id, 'owner', key, 'pending');
      const prepare = db.prepare.bind(db);
      db.prepare = (sql: string) => {
        if (sql.includes('ON CONFLICT(id) DO UPDATE SET')) sqlite.prepare('DELETE FROM posts WHERE id = ?').run(id);
        return prepare(sql);
      };
      const response = await request('/posts/commit', { postId: id, gifKey: key, text: 'A late commit' });
      assert.equal(response.status, 409, await response.text());
      assert.equal(sqlite.prepare('SELECT id FROM posts WHERE id = ?').get(id), undefined);
    } finally {
      sqlite.close();
    }
  });

  for (const [prefix, ext] of [
    ['audio', 'mp3'],
    ['video', 'mp4'],
  ]) {
    it(`publishes and edits owned legacy ${prefix} keys from the prepare routes`, async () => {
      const { sqlite, request } = fixture();
      try {
        const prepare = await request('/posts/prepare', { filename: `original.${ext}` });
        assert.equal(prepare.status, 200);
        const { postId, gifKey } = (await prepare.json()) as { postId: string; gifKey: string };
        assert.equal(gifKey, `${prefix}/${postId}.${ext}`);
        const commit = await request('/posts/commit', { postId, gifKey, text: 'Original media' });
        assert.equal(commit.status, 200, await commit.text());
        assert.equal(sqlite.prepare('SELECT status FROM posts WHERE id = ?').get(postId)?.status, 'published');

        const attachment = await request(`/posts/${postId}/prepare-attachment`, { filename: `edited.${ext}` });
        assert.equal(attachment.status, 200);
        const { key } = (await attachment.json()) as { key: string };
        assert.equal(key, `${prefix}/${postId}.${ext}`);
        const edit = await request(`/posts/${postId}`, { gif_key: key, text: 'Edited media' }, 'PUT');
        assert.equal(edit.status, 200, await edit.text());
        const stored = sqlite.prepare('SELECT gif_key, text FROM posts WHERE id = ?').get(postId);
        assert.equal(stored?.gif_key, key);
        assert.equal(stored?.text, 'Edited media');
      } finally {
        sqlite.close();
      }
    });

    it(`rejects another account's legacy ${prefix} keys on commit and edit without deleting objects`, async () => {
      const { sqlite, request, deletedKeys } = fixture();
      try {
        const ownedKey = `${prefix}/owned.${ext}`;
        const victimKey = `${prefix}/victim.${ext}`;
        sqlite
          .prepare('INSERT INTO posts (id, user_id, username, gif_key) VALUES (?, ?, ?, ?)')
          .run('owned', 'owner', 'owner', ownedKey);
        sqlite
          .prepare('INSERT INTO posts (id, user_id, username, gif_key) VALUES (?, ?, ?, ?)')
          .run('victim', 'other-user', 'other-user', victimKey);
        const commit = await request('/posts/commit', { postId: 'owned', gifKey: victimKey, text: 'Stolen' });
        assert.equal(commit.status, 422);
        const edit = await request('/posts/owned', { gif_key: victimKey }, 'PUT');
        assert.equal(edit.status, 422);
        assert.equal(sqlite.prepare("SELECT gif_key FROM posts WHERE id = 'owned'").get()?.gif_key, ownedKey);
        assert.deepEqual(deletedKeys, []);
      } finally {
        sqlite.close();
      }
    });
  }
});

describe('Arcade ingestion D1 bind-limit regressions', () => {
  for (const route of ['events', 'dwell']) {
    for (const size of [100, 101, 200]) {
      it(`records ${size} distinct published games through /games/${route}`, async () => {
        const { sqlite, validationQueries, validationIdBinds, request } = fixture();
        try {
          const ids = Array.from({ length: size }, (_, i) => `game-${i}`);
          const insert = sqlite.prepare('INSERT INTO posts (id, payload_key) VALUES (?, ?)');
          for (const id of ids) insert.run(id, `zip/${id}.zip`);
          const entries = ids.map((postId) => ({ postId, eventType: 'view', dwellMs: 3000, gameType: 'zip' }));
          const body = route === 'events' ? { sessionId: 'batch', events: entries } : { plays: entries };
          const response = await request(`/games/${route}`, body);
          assert.equal(response.status, 200, await response.text());
          assert.deepEqual(validationIdBinds.flat(), ids);
          assert.ok(validationQueries.every((values) => values.length <= 100));
          const stored = sqlite.prepare('SELECT post_id FROM user_game_plays ORDER BY post_id').all();
          assert.deepEqual(
            stored.map((row) => row.post_id),
            [...ids].sort(),
          );
          if (route === 'events') {
            assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM arcade_events').get()?.count, size);
          }
        } finally {
          sqlite.close();
        }
      });
    }

    it(`filters unknown, hidden, pending and non-game IDs across chunks in /games/${route}`, async () => {
      const { sqlite, validationIdBinds, request } = fixture();
      try {
        const ids = Array.from({ length: 104 }, (_, i) => `game-${i}`);
        const insert = sqlite.prepare(
          'INSERT INTO posts (id, payload_key, swf_key, status, hidden) VALUES (?, ?, ?, ?, ?)',
        );
        for (const id of ids.slice(0, 100)) insert.run(id, `zip/${id}.zip`, null, 'published', 0);
        insert.run(ids[100], null, 'swf/game.swf', 'published', 0);
        insert.run(ids[101], 'zip/hidden.zip', null, 'published', 1);
        insert.run(ids[102], 'zip/pending.zip', null, 'pending', 0);
        insert.run(ids[103], null, null, 'published', 0);
        const entries = [...ids, 'missing', ids[0]].map((postId) => ({ postId, eventType: 'view', dwellMs: 3000 }));
        const body = route === 'events' ? { sessionId: 'filtered', events: entries } : { plays: entries };
        const response = await request(`/games/${route}`, body);
        assert.equal(response.status, 200, await response.text());
        assert.deepEqual(validationIdBinds.flat(), [...ids, 'missing']);
        const stored = sqlite.prepare('SELECT post_id FROM user_game_plays ORDER BY post_id').all();
        assert.deepEqual(
          stored.map((row) => row.post_id),
          [...ids.slice(0, 101), ids[0]].sort(),
        );
      } finally {
        sqlite.close();
      }
    });
  }
});
