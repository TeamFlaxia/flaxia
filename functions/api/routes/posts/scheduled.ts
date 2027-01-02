import { Hono } from 'hono';
import { extractMentionHandles } from '../../../lib/activitypub/text.ts';
import { publishScheduledPostNow } from '../../../lib/scheduled-posts.ts';
import { normalizeScheduledAt } from '../../../lib/scheduled-time.ts';
import { requireAuth, resolveMentions } from '../../helpers';
import { type Bindings, bindingsFromContext, type PostRow, type Variables } from '../../types';
import { enrichFeedPosts, isValidPostId, postTextEntitlementError } from './helpers.ts';

export const scheduled = new Hono<{ Bindings: Bindings; Variables: Variables }>();

const SCHEDULED_POST_SELECT = `SELECT p.id, p.user_id, p.username, u.display_name, u.avatar_key, u.badge_type, u.name_color, u.equipped_title_id, t.name AS title_name, t.name_ja AS title_name_ja, t.icon AS title_icon, u.language as author_language, p.text, p.hashtags, p.mentions, p.gif_key, p.payload_key, p.swf_key, p.thumbnail_key, p.game_description, p.game_title, p.fresh_count, COALESCE(p.reload_count, 0) as reload_count, COALESCE(p.bookmark_count, 0) as bookmark_count, COALESCE(p.reply_count, 0) as reply_count, COALESCE(p.impressions, 0) as impressions, p.parent_id, p.root_id, COALESCE(p.depth, 0) as depth, COALESCE(p.status, 'published') as status, p.hidden, p.created_at, p.scheduled_at, p.edited_at, p.visibility FROM posts p LEFT JOIN users u ON p.user_id = u.id LEFT JOIN titles t ON t.id = u.equipped_title_id`;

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

// PATCH /api/posts/:id/schedule — owner-only text and/or reschedule edit for a scheduled post.
scheduled.patch('/posts/:id/schedule', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Unauthorized' }, 401);
    const env = bindingsFromContext(c);
    const postId = c.req.param('id');
    if (!isValidPostId(postId)) {
      return c.json({ error: 'Invalid post ID format' }, 422);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 422);
    }
    if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
      return c.json({ error: 'Invalid JSON body' }, 422);
    }
    const body = rawBody as Record<string, unknown>;
    const hasText = Object.hasOwn(body, 'text');
    const hasScheduledAt = Object.hasOwn(body, 'scheduledAt');
    if (!hasText && !hasScheduledAt) {
      return c.json({ error: 'Nothing to update' }, 422);
    }

    let trimmed = '';
    let hashtagsJson = '';
    if (hasText) {
      if (typeof body.text !== 'string') {
        return c.json({ error: 'Text must be between 1 and 200 characters' }, 422);
      }
      trimmed = body.text.trim();
      if (trimmed.length < 1 || trimmed.length > 200) {
        return c.json({ error: 'Text must be between 1 and 200 characters' }, 422);
      }
      const hashtagRegex = /#([a-zA-Z0-9_\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+)/gu;
      const hashtagSet = new Set<string>();
      let match: RegExpExecArray | null;
      while ((match = hashtagRegex.exec(trimmed)) !== null) {
        hashtagSet.add(match[1]);
      }
      const hashtags = Array.from(hashtagSet);
      if (hashtags.length > 5) {
        return c.json({ error: 'Maximum 5 hashtags allowed' }, 422);
      }
      hashtagsJson = JSON.stringify(hashtags);
    }

    let nextScheduledAt: string | null = null;
    if (hasScheduledAt) {
      const normalized = normalizeScheduledAt(body.scheduledAt);
      if (!normalized.scheduledAt) {
        return c.json(
          { error: normalized.error ?? 'scheduledAt must be an ISO 8601 datetime string with timezone' },
          422,
        );
      }
      nextScheduledAt = normalized.scheduledAt;
    }

    const existing = await env.DB.prepare(
      'SELECT id, user_id, username, text, hashtags, mentions, status, scheduled_at, edited_at FROM posts WHERE id = ?',
    )
      .bind(postId)
      .first<{
        id: string;
        user_id: string;
        username: string;
        text: string;
        hashtags: string | null;
        mentions: string | null;
        status: string;
        scheduled_at: string | null;
        edited_at: string | null;
      }>();
    if (!existing || existing.user_id !== user.id) {
      return c.json({ error: 'Post not found' }, 404);
    }
    if (existing.status !== 'scheduled') {
      return c.json({ error: 'Post is no longer scheduled' }, 409);
    }

    const now = new Date().toISOString();
    let nextText = existing.text;
    let nextHashtags = existing.hashtags ?? '[]';
    let nextMentions = existing.mentions ?? '[]';
    let nextEditedAt = existing.edited_at ?? null;

    if (hasText) {
      // Keep an already-colored post editable after a lapse, but do not let a
      // non-member add or keep color markers in a *changed* body.
      if (body.text !== existing.text && trimmed !== existing.text) {
        const textError = await postTextEntitlementError(c, env.DB, user.id, trimmed);
        if (textError) return textError;
      }
      const mentionedHandles = extractMentionHandles(trimmed);
      nextText = trimmed;
      nextHashtags = hashtagsJson;
      nextMentions = await resolveMentions(env.DB, mentionedHandles, existing.username, env);
      nextEditedAt = trimmed !== existing.text ? now : nextEditedAt;
    }

    if (!hasScheduledAt) {
      if (!existing.scheduled_at) {
        return c.json({ error: 'Post is no longer scheduled' }, 409);
      }
      nextScheduledAt = existing.scheduled_at;
    }

    // Conditional claim mirrors the publisher so an edit racing with
    // publish-now cannot overwrite a post that just left the scheduled state.
    const result = await env.DB.prepare(
      `UPDATE posts SET text = ?, hashtags = ?, mentions = ?, scheduled_at = ?, edited_at = ?
       WHERE id = ? AND user_id = ? AND status = 'scheduled'`,
    )
      .bind(nextText, nextHashtags, nextMentions, nextScheduledAt, nextEditedAt, postId, user.id)
      .run();
    if (!result.success) {
      return c.json({ error: 'Failed to update scheduled post' }, 500);
    }
    if ((result.meta?.changes ?? 0) === 0) {
      const current = await env.DB.prepare('SELECT id, user_id, status FROM posts WHERE id = ?')
        .bind(postId)
        .first<{ id: string; user_id: string; status: string }>();
      if (!current || current.user_id !== user.id) {
        return c.json({ error: 'Post not found' }, 404);
      }
      return c.json({ error: 'Post is no longer scheduled' }, 409);
    }

    const post = await env.DB.prepare(`${SCHEDULED_POST_SELECT} WHERE p.id = ?`).bind(postId).first<PostRow>();
    if (!post) return c.json({ error: 'Post not found' }, 404);

    await enrichFeedPosts([post], env.DB, user.id, env);
    return c.json({ post });
  } catch (error: unknown) {
    console.error('Scheduled post update error:', error);
    return c.json({ error: 'Failed to update scheduled post' }, 500);
  }
});
