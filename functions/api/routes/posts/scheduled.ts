import { Hono } from 'hono';
import { publishScheduledPostNow } from '../../../lib/scheduled-posts.ts';
import { requireAuth } from '../../helpers';
import { type Bindings, bindingsFromContext, type PostRow, type Variables } from '../../types';
import { enrichFeedPosts, isValidPostId } from './helpers.ts';

export const scheduled = new Hono<{ Bindings: Bindings; Variables: Variables }>();

const SCHEDULED_POST_SELECT = `SELECT p.id, p.user_id, p.username, u.display_name, u.avatar_key, u.badge_type, u.name_color, u.equipped_title_id, t.name AS title_name, t.name_ja AS title_name_ja, t.icon AS title_icon, u.language as author_language, p.text, p.hashtags, p.mentions, p.gif_key, p.payload_key, p.swf_key, p.thumbnail_key, p.game_description, p.game_title, p.fresh_count, COALESCE(p.reload_count, 0) as reload_count, COALESCE(p.bookmark_count, 0) as bookmark_count, COALESCE(p.reply_count, 0) as reply_count, COALESCE(p.impressions, 0) as impressions, p.parent_id, p.root_id, COALESCE(p.depth, 0) as depth, COALESCE(p.status, 'published') as status, p.hidden, p.created_at, p.scheduled_at, p.visibility FROM posts p LEFT JOIN users u ON p.user_id = u.id LEFT JOIN titles t ON t.id = u.equipped_title_id`;

// GET /api/posts/scheduled — current user's scheduled posts in due order.
scheduled.get('/posts/scheduled', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Unauthorized' }, 401);
    const env = bindingsFromContext(c);

    const result = await env.DB.prepare(
      `${SCHEDULED_POST_SELECT} WHERE p.user_id = ? AND p.status = 'scheduled' AND p.actor_id IS NULL ORDER BY p.scheduled_at ASC, p.created_at ASC`,
    )
      .bind(user.id)
      .all<PostRow>();
    if (!result.success) {
      return c.json({ error: 'Failed to fetch scheduled posts' }, 500);
    }

    const posts = result.results ?? [];
    await enrichFeedPosts(posts, env.DB, user.id, env);
    return c.json({ posts });
  } catch (error: unknown) {
    console.error('Scheduled posts fetch error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

// POST /api/posts/:id/publish-now — publish one owned scheduled post now.
scheduled.post('/posts/:id/publish-now', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Unauthorized' }, 401);
    const env = bindingsFromContext(c);
    const postId = c.req.param('id');
    if (!isValidPostId(postId)) {
      return c.json({ error: 'Invalid post ID format' }, 422);
    }

    const existing = await env.DB.prepare('SELECT id, user_id, status FROM posts WHERE id = ?')
      .bind(postId)
      .first<{ id: string; user_id: string; status: string }>();
    if (!existing) return c.json({ error: 'Post not found' }, 404);
    if (existing.user_id !== user.id) return c.json({ error: 'Forbidden' }, 403);
    if (existing.status !== 'scheduled') {
      return c.json({ error: 'Post is not scheduled' }, 400);
    }

    const published = await publishScheduledPostNow(env, postId, user.id);
    if (!published) {
      return c.json({ error: 'Post could not be published' }, 409);
    }

    const post = await env.DB.prepare(`${SCHEDULED_POST_SELECT} WHERE p.id = ?`).bind(postId).first<PostRow>();
    if (!post) return c.json({ error: 'Post not found' }, 404);

    await enrichFeedPosts([post], env.DB, user.id, env);
    return c.json({ post });
  } catch (error: unknown) {
    console.error('Scheduled publish-now error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});
