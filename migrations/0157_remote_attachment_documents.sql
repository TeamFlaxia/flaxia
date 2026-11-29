-- Remote archives are link-only "document" attachments.
--
-- SQLite cannot ALTER a CHECK constraint, so post_attachments is rebuilt with
-- the widened kind allowlist. Remote documents stay rows pointing at the
-- origin URL; their bytes are never mirrored and never executed in a sandbox.
--
-- Replay safe: a second pass copies the already-widened table into a new one,
-- drops the old copy and renames it back. The CREATE INDEX is IF NOT EXISTS.

PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS post_attachments_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'audio', 'video', 'document')),
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

INSERT INTO post_attachments_new (id, post_id, r2_key, kind, position, created_at)
SELECT id, post_id, r2_key, kind, position, created_at FROM post_attachments
WHERE NOT EXISTS (SELECT 1 FROM post_attachments_new WHERE post_attachments_new.id = post_attachments.id);

DROP TABLE post_attachments;

ALTER TABLE post_attachments_new RENAME TO post_attachments;

CREATE INDEX IF NOT EXISTS idx_post_attachments_post ON post_attachments(post_id, position);

PRAGMA foreign_keys = ON;
