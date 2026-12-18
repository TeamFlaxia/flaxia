-- Timed video comments are ordinary replies: the reply text lives in posts,
-- and this table only stores where in which video it should appear. Keeping
-- the anchor separate means thread, notifications, reply_count, deletion,
-- reporting, blocking and visibility all keep their existing semantics.
--
-- attachment_key is the video's r2_key (post_attachments.r2_key, or the legacy
-- posts.gif_key for single-media posts). One reply has at most one anchor.

CREATE TABLE IF NOT EXISTS post_media_anchors (
  post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
  attachment_key TEXT NOT NULL,
  time_ms INTEGER NOT NULL CHECK (time_ms >= 0),
  position TEXT NOT NULL DEFAULT 'danmaku'
    CHECK (position IN ('danmaku', 'top', 'bottom')),
  color TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_post_media_anchors_media
  ON post_media_anchors(attachment_key, time_ms);
