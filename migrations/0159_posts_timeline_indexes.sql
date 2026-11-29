-- Restore the timeline/search indexes dropped with the old posts table.
-- Split from 0158 to stay under D1's per-request CPU limit.
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_user_id_created ON posts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_user_text_created ON posts(user_id, text, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_parent ON posts(parent_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_posts_root ON posts(root_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_posts_status ON posts(status);
CREATE INDEX IF NOT EXISTS idx_posts_ap_object_id ON posts(ap_object_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_ap_object_id_unique
  ON posts(ap_object_id) WHERE ap_object_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_posts_timeline
  ON posts(status, parent_id, created_at DESC) WHERE parent_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_posts_timeline_id
  ON posts(status, parent_id, created_at DESC, id DESC)
  WHERE parent_id IS NULL AND status='published' AND hidden=0;
CREATE INDEX IF NOT EXISTS idx_posts_recommended_engagement
  ON posts(status, hidden, parent_id, engagement_hotness DESC, created_at DESC)
  WHERE parent_id IS NULL AND status = 'published' AND hidden = 0;
CREATE INDEX IF NOT EXISTS idx_posts_games_trending
  ON posts((fresh_count + impressions) DESC, created_at DESC)
  WHERE parent_id IS NULL AND status='published' AND hidden=0
    AND payload_key IS NOT NULL AND swf_key IS NULL;
CREATE INDEX IF NOT EXISTS idx_posts_gif_key ON posts(gif_key) WHERE gif_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_posts_payload_key ON posts(payload_key) WHERE payload_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_posts_swf_key ON posts(swf_key) WHERE swf_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_posts_thumbnail_key ON posts(thumbnail_key) WHERE thumbnail_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_posts_ai_tags ON posts(ai_tags);
