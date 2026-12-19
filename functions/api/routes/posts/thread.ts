import { Hono } from 'hono';
import { embedPost } from '../../../lib/crowd';
import { waitUntil } from '../../../lib/notify';
import { clampLimit } from '../../../lib/pagination';
import type { Db } from '../../../lib/ports/index.ts';
import { EXACT_DUPLICATE_FILTER } from '../../../lib/post-visibility';
import { runInBackground } from '../../../lib/scan/index';
import { enrichPostsForFeed } from '../../feed-enrichment';
import { resolveRequestUser } from '../../helpers';
import type { Bindings, PostRow, Variables } from '../../types';
import { visibilityFilter } from './helpers.ts';

// Read paths for a conversation: replies, full thread, and the timed-comment
// feed of a video. Split out of replies.ts to keep that route module focused
// on writing replies (and under the file-size ratchet).

export const thread = new Hono<{ Bindings: Bindings; Variables: Variables }>();

type MediaAnchorRow = {
  post_id: string;
  attachment_key: string;
  time_ms: number;
  position: string;
  color: string | null;
};

/**
 * Attach anchor metadata to already-fetched replies. Rows without an anchor
 * stay untouched so existing response shapes do not change.
 */
async function attachMediaAnchors(db: Db, posts: Array<Record<string, unknown>>): Promise<void> {
  const ids = posts.map((post) => post.id).filter((id): id is string => typeof id === 'string');
  if (ids.length === 0) return;
  // D1 caps a statement at 100 bound parameters, and a thread may have 200
  // replies: chunk the lookup instead of failing the whole thread.
  const byPost = new Map<string, MediaAnchorRow>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const rows = await db
      .prepare(
        `SELECT post_id, attachment_key, time_ms, position, color
         FROM post_media_anchors WHERE post_id IN (${chunk.map(() => '?').join(',')})`,
      )
      .bind(...chunk)
      .all<MediaAnchorRow>();
    for (const row of rows.results ?? []) byPost.set(row.post_id, row);
  }
  if (byPost.size === 0) return;
  for (const post of posts) {
    const row = byPost.get(post.id as string);
    if (!row) continue;
    post.media_anchor = {
      attachmentKey: row.attachment_key,
      timeMs: row.time_ms,
      position: row.position,
      color: row.color,
    };
  }
}

thread.get('/posts/:id/replies', async (c) => {
  try {
    const postId = c.req.param('id');
    const cursor = c.req.query('cursor');
    const limit = clampLimit(c.req.query('limit'), 20, 50);

    // Reuse the user authMiddleware already resolved; session is optional here.
    const user = await resolveRequestUser(c, c.get('user'));
    const currentUserId = user?.id ?? null;
    const visibility = visibilityFilter(currentUserId);

    if (!c.env.DB) {
      return c.json({ error: 'Database not available' }, 500);
    }

    // Verify parent post exists, is published, and is visible to this viewer
    const parentPost = await c.env.DB.prepare(
      "SELECT id, user_id, username, text, hashtags, mentions, gif_key, payload_key, swf_key, fresh_count, COALESCE(reload_count, 0) as reload_count, COALESCE(reply_count, 0) as reply_count, parent_id, root_id, COALESCE(depth, 0) as depth, COALESCE(status, 'published') as status, created_at, visibility FROM posts p WHERE p.id = ? AND p.actor_id IS NULL AND p.status = 'published' AND p.hidden = 0 " +
        visibility.sql,
    )
      .bind(postId, ...visibility.params)
      .first();

    if (!parentPost) {
      return c.json({ error: 'Post not found' }, 404);
    }

    let query = `SELECT p.id, p.user_id, p.username, p.text, p.hashtags, p.mentions, p.gif_key, p.payload_key, p.swf_key, p.fresh_count, COALESCE(p.reload_count, 0) as reload_count, COALESCE(p.bookmark_count, 0) as bookmark_count, COALESCE(p.reply_count, 0) as reply_count, p.parent_id, p.root_id, COALESCE(p.depth, 0) as depth, COALESCE(p.status, 'published') as status, p.created_at, p.visibility,
       u.display_name, u.avatar_key, u.badge_type, u.name_color, u.equipped_title_id, t.name AS title_name, t.name_ja AS title_name_ja, t.icon AS title_icon, u.language as author_language
       FROM posts p
       LEFT JOIN users u ON p.user_id = u.id
          LEFT JOIN titles t ON t.id = u.equipped_title_id
       WHERE p.parent_id = ? AND p.actor_id IS NULL AND p.status = 'published' AND p.hidden = 0 ${EXACT_DUPLICATE_FILTER} ${visibility.sql}
       ORDER BY p.created_at ASC LIMIT ?`;
    const params: Array<unknown> = [postId, ...visibility.params, limit];

    if (cursor) {
      query = `SELECT p.id, p.user_id, p.username, p.text, p.hashtags, p.mentions, p.gif_key, p.payload_key, p.swf_key, p.fresh_count, COALESCE(p.reload_count, 0) as reload_count, COALESCE(p.bookmark_count, 0) as bookmark_count, COALESCE(p.reply_count, 0) as reply_count, p.parent_id, p.root_id, COALESCE(p.depth, 0) as depth, COALESCE(p.status, 'published') as status, p.created_at, p.visibility,
       u.display_name, u.avatar_key, u.badge_type, u.name_color, u.equipped_title_id, t.name AS title_name, t.name_ja AS title_name_ja, t.icon AS title_icon, u.language as author_language
       FROM posts p
       LEFT JOIN users u ON p.user_id = u.id
          LEFT JOIN titles t ON t.id = u.equipped_title_id
       WHERE p.parent_id = ? AND p.actor_id IS NULL AND p.status = 'published' AND p.hidden = 0 ${EXACT_DUPLICATE_FILTER} ${visibility.sql} AND p.created_at < ?
       ORDER BY p.created_at ASC LIMIT ?`;
      params.splice(1 + visibility.params.length, 0, cursor);
    }

    const result = await c.env.DB.prepare(query)
      .bind(...params)
      .all();

    if (!result.success) {
      return c.json({ error: 'Failed to fetch replies' }, 500);
    }

    const replies = result.results || [];
    const _nextCursor = replies.length === limit ? replies[replies.length - 1].created_at : null;

    // Enrich parent and replies in a single batch. The old code ran the same
    // four enrichment queries twice (once on replies, then again on both the
    // parent and replies) before responding.
    const allPosts: Array<Record<string, unknown>> = [
      parentPost as Record<string, unknown>,
      ...(replies as Array<Record<string, unknown>>),
    ];
    await enrichPostsForFeed(allPosts as PostRow[], c.env.DB, currentUserId, c.env);
    await attachMediaAnchors(c.env.DB, replies as Array<Record<string, unknown>>);

    // Trigger vector embedding for unprocessed posts in background.
    const toEmbed = allPosts.filter((p) => p.text).map((p) => ({ id: p.id, preview: p.text }));
    if (toEmbed.length > 0) {
      const existingRows = await c.env.DB.prepare(
        `SELECT post_id FROM post_embeddings WHERE post_id IN (${toEmbed.map(() => '?').join(',')})`,
      )
        .bind(...toEmbed.map((p) => p.id as string))
        .all<{ post_id: string }>();
      const existingIds = new Set((existingRows.results || []).map((r) => r.post_id));
      for (const p of toEmbed) {
        if (!existingIds.has(p.id as string)) {
          runInBackground(
            c,
            () => embedPost(c.env.DB, c.env, p.id as string, p.preview as string),
            'Background embed failed',
          );
        }
      }
    }

    return c.json({ root: parentPost, replies });
  } catch (error: unknown) {
    console.error('Thread fetch error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

// GET /api/posts/:id/thread - get full thread
thread.get('/posts/:id/thread', async (c) => {
  try {
    const postId = c.req.param('id');

    const user = await resolveRequestUser(c, c.get('user'));
    const currentUserId = user?.id ?? null;
    const visibility = visibilityFilter(currentUserId);

    if (!c.env.DB) {
      return c.json({ error: 'Database not available' }, 500);
    }

    const post = await c.env.DB.prepare(
      "SELECT id, user_id, username, text, hashtags, mentions, gif_key, payload_key, swf_key, thumbnail_key, game_description, game_title, fresh_count, COALESCE(reply_count, 0) as reply_count, parent_id, root_id, COALESCE(depth, 0) as depth, COALESCE(status, 'published') as status, created_at, visibility FROM posts p WHERE p.id = ? AND p.actor_id IS NULL AND p.status = 'published' AND p.hidden = 0 " +
        visibility.sql,
    )
      .bind(postId, ...visibility.params)
      .first();

    if (!post) {
      return c.json({ error: 'Post not found' }, 404);
    }

    const rootId = (post as Record<string, unknown>).root_id || (post as Record<string, unknown>).id;

    const rootPost = await c.env.DB.prepare(
      `SELECT p.id, p.user_id, p.username, p.text, p.hashtags, p.mentions, p.gif_key, p.payload_key, p.swf_key, p.thumbnail_key, p.game_description, p.game_title, p.fresh_count, COALESCE(p.reload_count, 0) as reload_count, COALESCE(p.bookmark_count, 0) as bookmark_count, COALESCE(p.reply_count, 0) as reply_count, COALESCE(p.impressions, 0) as impressions, p.parent_id, p.root_id, COALESCE(p.depth, 0) as depth, COALESCE(p.status, 'published') as status, p.created_at, p.visibility,
       u.display_name, u.avatar_key, u.badge_type, u.name_color, u.equipped_title_id, t.name AS title_name, t.name_ja AS title_name_ja, t.icon AS title_icon, u.language as author_language
       FROM posts p
       LEFT JOIN users u ON p.user_id = u.id
          LEFT JOIN titles t ON t.id = u.equipped_title_id
       WHERE p.id = ? AND p.actor_id IS NULL AND p.status = 'published' AND p.hidden = 0 ${visibility.sql}`,
    )
      .bind(rootId, ...visibility.params)
      .first();

    if (!rootPost) {
      return c.json({ error: 'Thread not found' }, 404);
    }

    const repliesResult = await c.env.DB.prepare(
      `SELECT p.id, p.user_id, p.username, p.text, p.hashtags, p.mentions, p.gif_key, p.payload_key, p.swf_key, p.thumbnail_key, p.game_description, p.game_title, p.fresh_count, COALESCE(p.reload_count, 0) as reload_count, COALESCE(p.bookmark_count, 0) as bookmark_count, COALESCE(p.reply_count, 0) as reply_count, COALESCE(p.impressions, 0) as impressions, p.parent_id, p.root_id, COALESCE(p.depth, 0) as depth, COALESCE(p.status, 'published') as status, p.created_at, p.visibility,
       u.display_name, u.avatar_key, u.badge_type, u.name_color, u.equipped_title_id, t.name AS title_name, t.name_ja AS title_name_ja, t.icon AS title_icon, u.language as author_language
       FROM posts p
       LEFT JOIN users u ON p.user_id = u.id
          LEFT JOIN titles t ON t.id = u.equipped_title_id
       WHERE p.root_id = ? AND p.actor_id IS NULL AND p.status = 'published' AND p.hidden = 0 AND p.id != ? ${EXACT_DUPLICATE_FILTER} ${visibility.sql}
       ORDER BY p.created_at ASC LIMIT 200`,
    )
      .bind(rootId, rootId, ...visibility.params)
      .all();

    if (!repliesResult.success) {
      return c.json({ error: 'Failed to fetch thread' }, 500);
    }

    const replies = repliesResult.results || [];

    // Root and replies were fetched in one pass. Enrich the merged array once:
    // the shared feed helper runs polls + quotes + attachments + reactions +
    // viewer flags in a single Promise.all instead of eight serial awaits.
    const allPosts: Array<Record<string, unknown>> = [
      rootPost as Record<string, unknown>,
      ...(replies as Array<Record<string, unknown>>),
    ];
    const embedPreviews = allPosts.filter((p) => p.text).map((p) => ({ id: p.id, preview: p.text }));
    await enrichPostsForFeed(allPosts as PostRow[], c.env.DB, currentUserId, c.env);
    await attachMediaAnchors(c.env.DB, replies as Array<Record<string, unknown>>);

    // Vector embedding is background work. Neither the existence query nor the
    // embedPost dispatch may hold up the thread response.
    waitUntil(
      c,
      async () => {
        const toEmbed = embedPreviews;
        if (toEmbed.length === 0) return;
        const existingRows = await c.env.DB.prepare(
          `SELECT post_id FROM post_embeddings WHERE post_id IN (${toEmbed.map(() => '?').join(',')})`,
        )
          .bind(...toEmbed.map((p) => p.id as string))
          .all<{ post_id: string }>();
        const existingIds = new Set((existingRows.results || []).map((r) => r.post_id));
        for (const p of toEmbed) {
          if (!existingIds.has(p.id as string)) {
            runInBackground(
              c,
              () => embedPost(c.env.DB, c.env, p.id as string, p.preview as string),
              'Background embed failed',
            );
          }
        }
      },
      'thread-embed',
    );

    return c.json({ root: rootPost, replies });
  } catch (error: unknown) {
    console.error('Thread fetch error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

type MediaCommentRow = {
  id: string;
  user_id: string;
  username: string;
  text: string;
  created_at: string;
  display_name: string | null;
  time_ms: number;
  position: string;
  color: string | null;
};

/**
 * GET /api/posts/:id/media-comments
 *
 * The timed-comment overlay's feed: anchored replies of one video, as a light
 * projection (no enrichment). Visibility is the same predicate as the thread.
 * `after` is the createdAt cursor from the previous page, so polling only
 * transfers new rows.
 */
thread.get('/posts/:id/media-comments', async (c) => {
  try {
    const postId = c.req.param('id');
    const attachmentKey = c.req.query('key') ?? '';
    const after = c.req.query('after') ?? '';
    const limit = clampLimit(c.req.query('limit'), 500, 1000);

    const user = await resolveRequestUser(c, c.get('user'));
    const currentUserId = user?.id ?? null;
    const visibility = visibilityFilter(currentUserId);

    if (!c.env.DB) {
      return c.json({ error: 'Database not available' }, 500);
    }

    const parent = await c.env.DB.prepare(
      `SELECT p.id FROM posts p
       WHERE p.id = ? AND p.actor_id IS NULL AND p.status = 'published' AND p.hidden = 0 ${visibility.sql}`,
    )
      .bind(postId, ...visibility.params)
      .first<{ id: string }>();

    if (!parent) {
      return c.json({ error: 'Post not found' }, 404);
    }

    const filters = ['p.parent_id = ?', 'p.actor_id IS NULL', "p.status = 'published'", 'p.hidden = 0'];
    const params: Array<unknown> = [postId];
    if (attachmentKey) {
      filters.push('a.attachment_key = ?');
      params.push(attachmentKey);
    }
    if (after) {
      // Opaque composite cursor (`createdAt|id`): created_at alone can tie and
      // silently skip a comment at a page boundary.
      const separator = after.indexOf('|');
      if (separator === -1) {
        filters.push('p.created_at > ?');
        params.push(after);
      } else {
        const afterCreatedAt = after.slice(0, separator);
        const afterId = after.slice(separator + 1);
        filters.push('(p.created_at > ? OR (p.created_at = ? AND p.id > ?))');
        params.push(afterCreatedAt, afterCreatedAt, afterId);
      }
    }

    const where = `${filters.join(' AND ')} ${visibility.sql} ${EXACT_DUPLICATE_FILTER}`;
    const select = `SELECT p.id, p.user_id, p.username, p.text, p.created_at, u.display_name,
       a.time_ms, a.position, a.color
       FROM posts p
       JOIN post_media_anchors a ON a.post_id = p.id
       LEFT JOIN users u ON u.id = p.user_id
       WHERE ${where}`;
    const rows = after
      ? await c.env.DB.prepare(`${select} ORDER BY p.created_at ASC, p.id ASC LIMIT ?`)
          .bind(...params, ...visibility.params, limit)
          .all<MediaCommentRow>()
      : await c.env.DB.prepare(`${select} ORDER BY p.created_at DESC, p.id DESC LIMIT ?`)
          .bind(...params, ...visibility.params, limit)
          .all<MediaCommentRow>();

    if (!rows.success) {
      return c.json({ error: 'Failed to fetch media comments' }, 500);
    }

    // The first page is fetched newest-first so a busy video keeps its recent
    // comments; reverse it so the cursor is always the newest createdAt.
    const comments = (rows.results ?? []).reverse().map((row) => ({
      id: row.id,
      timeMs: row.time_ms,
      text: row.text,
      position: row.position,
      color: row.color,
      username: row.username,
      displayName: row.display_name ?? null,
      mine: currentUserId !== null && row.user_id === currentUserId,
      createdAt: row.created_at,
    }));
    const newest = comments[comments.length - 1];
    const cursor = newest ? `${newest.createdAt}|${newest.id}` : after || null;

    return c.json({ comments, cursor }, 200, { 'Cache-Control': 'no-store' });
  } catch (error: unknown) {
    console.error('Media comments fetch error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});
