-- Remaining indexes from the rebuilt posts table (second batch for D1 CPU).
CREATE INDEX IF NOT EXISTS idx_posts_quoted_post_id ON posts(quoted_post_id);
CREATE INDEX IF NOT EXISTS idx_posts_username_timeline
  ON posts(username, hidden, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_dup_cover
  ON posts(user_id, text, hidden, parent_id, created_at) WHERE status='published';
