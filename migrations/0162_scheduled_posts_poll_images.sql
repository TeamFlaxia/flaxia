-- Scheduled posts and poll images (PR1: scheduled posts + poll images + calendar foundations).
--
-- `posts.scheduled_at` is the planned publication instant for a post with
-- status = 'scheduled'. When the due publisher flips the row to 'published' it
-- also stamps created_at so the timeline orders the post by its real publish
-- time. The index keeps the due query small even with many future posts.
ALTER TABLE posts ADD COLUMN scheduled_at TEXT;

CREATE INDEX IF NOT EXISTS idx_posts_scheduled_due ON posts(status, scheduled_at);

-- Optional image attached to a poll. The value is an attachment key owned by
-- the poll's post (gif/{postId}/{slot}.{ext}); the poll row only references it.
ALTER TABLE polls ADD COLUMN image_key TEXT;
