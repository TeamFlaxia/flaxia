-- Dwell-time and habit-loop telemetry. Impressions were previously cumulative
-- only (`posts.impressions` + `user_post_impressions.last_seen_at`), so there
-- was no way to plot daily reach or reward the feed with actual reading time.
--
-- `arcade_events` / `user_game_plays` already carry game dwell; this table is
-- for post-surface events and Crowd participation. It intentionally keeps the
-- raw event so analytics can be recomputed and experiments can be compared.

CREATE TABLE IF NOT EXISTS engagement_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  target_id TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  variant TEXT NOT NULL DEFAULT 'control',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_engagement_events_user_created
  ON engagement_events(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_engagement_events_kind_created
  ON engagement_events(kind, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_engagement_events_target_kind
  ON engagement_events(target_id, kind, created_at DESC);
