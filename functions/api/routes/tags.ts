import { Hono } from 'hono';
import { EXACT_DUPLICATE_FILTER } from '../../lib/post-visibility';
import { enrichPostsForFeed } from '../feed-enrichment';
import { resolveRequestUser } from '../helpers';
import type { Bindings, PostRow, Variables } from '../types';
import { visibilityFilter } from './posts/helpers.ts';

const tags = new Hono<{ Bindings: Bindings; Variables: Variables }>();

const HASHTAG_PATTERN = /^[a-zA-Z0-9_\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+$/u;

/** Decode, strip one leading `#`, trim, and validate a tag path param. */
function parseTagParam(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  let tag: string;
  try {
    tag = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (tag.startsWith('#')) tag = tag.slice(1);
  tag = tag.trim();
  if (tag.length < 1 || tag.length > 20) return null;
  return HASHTAG_PATTERN.test(tag) ? tag : null;
}

const TAG_POSTS_SELECT = `SELECT p.id, p.user_id, p.username, u.display_name, u.avatar_key, u.badge_type, u.name_color, u.equipped_title_id, t.name AS title_name, t.name_ja AS title_name_ja, t.icon AS title_icon, u.language as author_language, p.text, p.hashtags, p.mentions, p.gif_key, p.payload_key, p.swf_key, p.thumbnail_key, p.fresh_count, COALESCE(p.reload_count, 0) as reload_count, COALESCE(p.bookmark_count, 0) as bookmark_count, COALESCE(p.reply_count, 0) as reply_count, COALESCE(p.impressions, 0) as impressions, p.parent_id, p.root_id, COALESCE(p.depth, 0) as depth, COALESCE(p.status, 'published') as status, p.created_at
  FROM posts p
  LEFT JOIN users u ON p.user_id = u.id
  LEFT JOIN titles t ON t.id = u.equipped_title_id`;

// GET /api/tags/:tag/posts?limit=20&cursor=<created_at>
// Local posts matching a hashtag or AI tag (case-insensitive).
tags.get('/tags/:tag/posts', async (c) => {
  try {
    if (!c.env.DB) {
      return c.json({ error: 'Database not available' }, 500);
    }

    const tag = parseTagParam(c.req.param('tag'));
    if (!tag) {
      return c.json({ error: 'Invalid tag' }, 400);
    }

    const limitRaw = c.req.query('limit');
    let limit = 20;
    if (limitRaw !== undefined) {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
        return c.json({ error: 'limit must be an integer between 1 and 50' }, 400);
      }
      limit = parsed;
    }

    const cursor = c.req.query('cursor');

    // Reuse the user authMiddleware already resolved; only fall back if the
    // middleware did not run for this request.
    const user = await resolveRequestUser(c, c.get('user'));
    const currentUserId: string | null = user?.id ?? null;
    const visibility = visibilityFilter(currentUserId);

    const blockFilter = currentUserId
      ? `AND p.user_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
         AND (p.actor_id IS NULL OR p.actor_id NOT IN (SELECT actor_url FROM ap_blocks WHERE local_user_id = ?))`
      : '';
    const blockParam = currentUserId ? [currentUserId, currentUserId] : [];

    const tagMatch = `(
      EXISTS (
        SELECT 1 FROM json_each(
          CASE WHEN json_valid(COALESCE(p.hashtags, '[]')) THEN COALESCE(p.hashtags, '[]') ELSE '[]' END
        ) WHERE LOWER(value) = LOWER(?)
      )
      OR EXISTS (
        SELECT 1 FROM json_each(
          CASE WHEN json_valid(COALESCE(p.ai_tags, '[]')) THEN COALESCE(p.ai_tags, '[]') ELSE '[]' END
        ) WHERE LOWER(value) = LOWER(?)
      )
    )`;
    const cursorSql = cursor ? 'AND p.created_at < ?' : '';
    const cursorParam = cursor ? [cursor] : [];

    const query = `${TAG_POSTS_SELECT}
      WHERE p.status = 'published' AND p.hidden = 0 AND p.parent_id IS NULL AND p.actor_id IS NULL
        AND ${tagMatch}
        ${cursorSql}
        ${blockFilter}
        ${EXACT_DUPLICATE_FILTER}
        ${visibility.sql}
      ORDER BY p.created_at DESC, p.id DESC
      LIMIT ?`;

    const result = await c.env.DB.prepare(query)
      .bind(tag, tag, ...cursorParam, ...blockParam, ...visibility.params, limit)
      .all();

    if (!result.success) {
      console.error('Tag posts query failed:', result);
      return c.json({ error: 'Failed to fetch posts' }, 500);
    }

    const posts = (result.results || []) as PostRow[];
    await enrichPostsForFeed(posts, c.env.DB, currentUserId, c.env);

    const nextCursor = posts.length >= limit ? (posts[posts.length - 1]?.created_at ?? null) : null;

    return c.json({ tag, posts, nextCursor }, 200);
  } catch (error: unknown) {
    console.error('Tag posts error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

// GET /api/tags/trending - top hashtags from recent posts
tags.get('/tags/trending', async (c) => {
  try {
    if (!c.env.DB) {
      return c.json({ error: 'Database not available' }, 500);
    }

    const recentCountParam = c.req.query('recent_count');
    const recentCount = recentCountParam ? parseInt(recentCountParam, 10) : 100;
    const validRecentCount = Number.isNaN(recentCount) || recentCount < 10 || recentCount > 1000 ? 100 : recentCount;

    // These aggregates are cached and served publicly, so they must only count
    // local posts that are public for everybody. Mirrored remote rows are not
    // displayed anywhere and must never influence trending tags.
    const visibility = visibilityFilter(null);

    const result = await c.env.DB.prepare(`
WITH recent_posts AS (
  SELECT p.id, p.hashtags, p.ai_tags
  FROM posts p
  WHERE p.hidden = 0 AND p.status = 'published' AND p.actor_id IS NULL
    ${visibility.sql}
  ORDER BY p.created_at DESC
  LIMIT ?
),
all_tags AS (
  SELECT value AS tag, recent_posts.id AS post_id
  FROM recent_posts, json_each(recent_posts.hashtags)
  UNION
  SELECT value AS tag, recent_posts.id AS post_id
  FROM recent_posts, json_each(recent_posts.ai_tags)
)
SELECT
  tag,
  COUNT(DISTINCT post_id) AS count,
  ROUND(
    COUNT(DISTINCT post_id) * 100.0 /
      MAX(1, (SELECT COUNT(*) FROM recent_posts)),
    1
  ) AS percentage
FROM all_tags
GROUP BY tag
ORDER BY count DESC, tag ASC
LIMIT 5
    `)
      .bind(...visibility.params, validRecentCount)
      .all();

    if (!result.success) {
      return c.json({ error: 'Failed to fetch trending tags' }, 500);
    }

    const tagsList = result.results || [];

    return c.json({ tags: tagsList }, 200, {
      'Cache-Control': 'public, max-age=60',
    });
  } catch (error: unknown) {
    console.error('Trending tags error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

// GET /api/tags/suggest?q=prefix - suggest hashtags matching prefix
tags.get('/tags/suggest', async (c) => {
  try {
    const q = c.req.query('q');
    if (!q || q.length < 1) {
      return c.json({ tags: [] });
    }

    const limit = Math.min(parseInt(c.req.query('limit') || '10', 10), 20);
    const prefix = q.toLowerCase();

    const visibility = visibilityFilter(null);
    const result = await c.env.DB.prepare(`
      SELECT DISTINCT value AS tag, COUNT(*) AS count
      FROM posts p, json_each(p.hashtags)
      WHERE p.hidden = 0 AND p.status = 'published' AND p.actor_id IS NULL
        ${visibility.sql}
        AND LOWER(value) LIKE ?
      GROUP BY value
      ORDER BY count DESC
      LIMIT ?
    `)
      .bind(...visibility.params, prefix + '%', limit)
      .all();

    const tagsList = result.results || [];
    return c.json({ tags: tagsList }, 200, {
      'Cache-Control': 'public, max-age=30',
    });
  } catch (error: unknown) {
    console.error('Tag suggest error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

export default tags;
