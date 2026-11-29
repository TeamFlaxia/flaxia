-- Imported Fediverse posts keep their full text (up to the 10,000-character
-- ingest cap), while locally authored posts stay at 200 characters. SQLite
-- cannot ALTER a CHECK constraint, so `posts` is rebuilt with a conditional
-- bound and all rows are restored.
--
-- The indexes and search triggers are deliberately moved into 0159-0161:
-- rebuilding them in the same D1 request exceeded the CPU time limit in
-- production (code 7429).
PRAGMA foreign_keys = OFF;

DROP TABLE IF EXISTS posts_new;

CREATE TABLE posts_new (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  username    TEXT NOT NULL,
  text        TEXT NOT NULL CHECK (
    CASE WHEN actor_id IS NOT NULL THEN length(text) <= 10000 ELSE length(text) <= 200 END
  ),
  hashtags    TEXT NOT NULL DEFAULT '[]',
  gif_key     TEXT,
  payload_key TEXT,
  fresh_count INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  status TEXT DEFAULT 'published',
  parent_id TEXT REFERENCES posts(id),
  root_id TEXT REFERENCES posts(id),
  depth INTEGER NOT NULL DEFAULT 0,
  reply_count INTEGER NOT NULL DEFAULT 0,
  swf_key TEXT,
  impressions INTEGER NOT NULL DEFAULT 0,
  mentions TEXT DEFAULT '[]',
  thumbnail_key TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  actor_id TEXT,
  bookmark_count INTEGER DEFAULT 0,
  sentiment_score REAL,
  sentiment_task_id TEXT,
  edited_at TEXT,
  engagement_hotness REAL NOT NULL DEFAULT 1.0,
  game_description TEXT DEFAULT '',
  quoted_post_id TEXT REFERENCES posts(id),
  reload_count INTEGER NOT NULL DEFAULT 0,
  ai_tags TEXT NOT NULL DEFAULT '[]',
  ap_object_id TEXT,
  game_title TEXT,
  visibility TEXT NOT NULL DEFAULT 'public',
  visibility_root_author_id TEXT
);

INSERT INTO posts_new (
  id, user_id, username, text, hashtags, gif_key, payload_key, fresh_count, created_at,
  status, parent_id, root_id, depth, reply_count, swf_key, impressions, mentions,
  thumbnail_key, hidden, actor_id, bookmark_count, sentiment_score, sentiment_task_id,
  edited_at, engagement_hotness, game_description, quoted_post_id, reload_count, ai_tags,
  ap_object_id, game_title, visibility, visibility_root_author_id
)
SELECT
  id, user_id, username, text, hashtags, gif_key, payload_key, fresh_count, created_at,
  status, parent_id, root_id, depth, reply_count, swf_key, impressions, mentions,
  thumbnail_key, hidden, actor_id, bookmark_count, sentiment_score, sentiment_task_id,
  edited_at, engagement_hotness, game_description, quoted_post_id, reload_count, ai_tags,
  ap_object_id, game_title, visibility, visibility_root_author_id
FROM posts;

DROP TABLE posts;
ALTER TABLE posts_new RENAME TO posts;

PRAGMA foreign_keys = ON;
