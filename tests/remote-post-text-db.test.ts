// Remote Notes are mirrored only as hidden rows for outbound federation; no
// remote body is displayed or hydrated. `posts.text` keeps its original
// 200-character CHECK for every row. These tests exercise the real migrated
// SQLite schema.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTestDatabase } from './helpers/d1.ts';

const CREATED_AT = '2026-01-01T00:00:00.000Z';

async function insertPost(
  db: ReturnType<typeof createTestDatabase>,
  id: string,
  text: string,
  actorId: string | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO posts (id, user_id, username, text, hashtags, status, created_at, actor_id)
       VALUES (?, '', 'author', ?, '[]', 'published', ?, ?)`,
    )
    .bind(id, text, CREATED_AT, actorId)
    .run();
}

describe('posts text constraint', () => {
  it('keeps the 200-character CHECK for local posts and hidden mirrors alike', async () => {
    const db = createTestDatabase();
    try {
      await insertPost(db, 'local-ok', 'a'.repeat(200), null);
      await assert.rejects(
        () => insertPost(db, 'local-too-long', 'a'.repeat(201), null),
        /length\(text\) <= 200/,
        'local posts must stay at 200 characters',
      );

      await insertPost(db, 'remote-ok', 'あ'.repeat(200), 'https://remote.example/users/alice');
      await assert.rejects(
        () => insertPost(db, 'remote-too-long', 'あ'.repeat(250), 'https://remote.example/users/alice'),
        /CHECK constraint failed/,
        'mirror rows must not smuggle a full remote body past the CHECK',
      );

      const stored = await db
        .prepare('SELECT length(text) AS length FROM posts WHERE id = ?')
        .bind('remote-ok')
        .first<{ length: number }>();
      assert.equal(stored?.length, 200);

      const sideTables = await db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%remote%text%'")
        .all<{ name: string }>();
      assert.deepEqual(sideTables.results, [], 'no full-text storage table may exist');

      // Dropping the posts rebuild left the child rows and search triggers intact.
      await db
        .prepare(
          "INSERT INTO post_attachments (post_id, r2_key, kind, position) VALUES ('local-ok', 'key', 'image', 0)",
        )
        .run();
      const attachments = await db.prepare('SELECT COUNT(*) AS n FROM post_attachments').first<{ n: number }>();
      assert.equal(attachments?.n, 1);

      await db
        .prepare(
          "INSERT INTO posts (id, user_id, username, text, parent_id, created_at) VALUES ('reply', '', 'author', 'ok', 'local-ok', ?)",
        )
        .bind(CREATED_AT)
        .run();
      await assert.rejects(
        () =>
          db
            .prepare(
              "INSERT INTO posts (id, user_id, username, text, parent_id, created_at) VALUES ('orphan', '', 'author', 'ok', 'missing', ?)",
            )
            .bind(CREATED_AT)
            .run(),
        /FOREIGN KEY constraint failed/,
      );

      const searchRow = await db
        .prepare("SELECT body FROM search_documents WHERE document_type = 'post' AND ref_id = 'remote-ok'")
        .first<{ body: string }>();
      assert.match(searchRow?.body ?? '', /あ/);
    } finally {
      db.close();
    }
  });
});
