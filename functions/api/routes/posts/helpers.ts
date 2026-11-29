import { type Context } from 'hono';
import { canUsePostColors } from '../../../../shared/entitlements.ts';
import { hasPostColors } from '../../../../shared/post-colors.ts';
import { enrichPostsWithRemoteAuthors } from '../../../lib/activitypub/authors';
import type { FederationEnv } from '../../../lib/activitypub/fetch.ts';
import { hydrateRemotePostTexts } from '../../../lib/activitypub/remote-note-text.ts';
import {
  enrichPostsWithAttachments,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENTS_PLUS,
  parseAttachmentKey,
} from '../../../lib/attachments';
import { getUserPlan } from '../../../lib/billing';
import { enrichPostsWithPolls, enrichPostsWithQuotes, enrichPostsWithReactions } from '../../feed-enrichment';
import { batchGetFreshAndBookmarkStatus } from '../../helpers';
import type { Bindings, PostRow, Variables } from '../../types';

export const POST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export function isValidPostId(value: unknown): value is string {
  return typeof value === 'string' && POST_ID_PATTERN.test(value);
}

export const LEGACY_MEDIA_KEY_RE =
  /^(?:gif|audio|video|payload|swf|zip|html|thumbnail)\/([A-Za-z0-9_-]{1,64})(?:\..+)?$/;
export const VERSION_MEDIA_KEY_RE = /^versions\/([A-Za-z0-9_-]{1,64})\//;

/**
 * True when a client-supplied R2 key names one of the caller's own posts.
 *
 * Without this, a request could attach another user's object to its own post
 * (hotlink/misattribution) or, worse, pass the victim's key on an edit so the
 * cleanup path deletes it from R2.
 */
export async function isOwnedMediaKey(db: D1Database, userId: string, key: unknown): Promise<boolean> {
  if (typeof key !== 'string' || key.length === 0 || key.length > 256) return false;
  const attachment = parseAttachmentKey(key);
  let postId: string | null = attachment?.postId ?? null;
  if (!postId) postId = key.match(LEGACY_MEDIA_KEY_RE)?.[1] ?? null;
  if (!postId) postId = key.match(VERSION_MEDIA_KEY_RE)?.[1] ?? null;
  if (!postId) return false;
  const row = await db
    .prepare("SELECT id FROM posts WHERE id = ? AND user_id = ? AND status IN ('pending', 'published')")
    .bind(postId, userId)
    .first();
  return Boolean(row);
}

// Step 3 — POST /api/posts/commit (protected)

export async function resolveAttachmentLimit(env: Bindings, userId: string): Promise<number> {
  if (!userId) return MAX_ATTACHMENTS;
  const plan = await getUserPlan(env, userId);
  return plan.isActive ? MAX_ATTACHMENTS_PLUS : MAX_ATTACHMENTS;
}

/** Text colors are a Flaxia+ (or reviewer) entitlement. */
export function colorEntitlementError(
  c: Context<{ Bindings: Bindings; Variables: Variables }>,
  text: string,
): Response | null {
  if (canUsePostColors(c.get('user')) || !hasPostColors(text)) return null;
  return c.json({ error: 'flaxia_plus_required', message: 'Text colors and styles require Flaxia+' }, 403);
}

export async function ensureReactionsTable(db: D1Database): Promise<void> {
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS reactions (
           post_id    TEXT NOT NULL,
           user_id    TEXT NOT NULL,
           emoji      TEXT NOT NULL,
           created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
           PRIMARY KEY (post_id, user_id, emoji)
         )`,
      )
      .run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_reactions_post ON reactions(post_id)').run();
  } catch (e) {
    console.error('Failed to ensure reactions table:', e);
  }
}

export const RECOMMENDED_SELECT = `SELECT p.id, p.user_id, p.username, u.display_name, u.avatar_key, u.badge_type, u.name_color, u.equipped_title_id, t.name AS title_name, t.name_ja AS title_name_ja, t.icon AS title_icon, u.language as author_language, p.text, p.hashtags, p.mentions, p.gif_key, p.payload_key, p.swf_key, p.thumbnail_key, p.fresh_count, COALESCE(p.reload_count, 0) as reload_count, COALESCE(p.bookmark_count, 0) as bookmark_count,
  COALESCE(p.reply_count, 0) as reply_count, 
  COALESCE(p.impressions, 0) as impressions, p.parent_id, p.root_id, COALESCE(p.depth, 0) as depth, COALESCE(p.status, 'published') as status, p.created_at, p.actor_id, p.ap_object_id, (p.actor_id IS NOT NULL) AS is_remote, p.visibility`;

/**
 * SQL predicate that limits rows of `posts p` to what a local viewer may see.
 *
 * - `public` / `unlisted` are visible to everyone.
 * - Remote Notes obey their stored visibility too: the inbound ActivityPub
 *   handler derives it from the Note's audience.
 * - `private` (Followers only) is visible to the post's author, to the thread's
 *   original author (`visibility_root_author_id`) and to local followers of the
 *   original author (falling back to the poster for legacy rows), so a private
 *   reply keeps its parent audience and its parent author can read it.
 * - `direct` is visible to the author and local users in `mentions.user_id`.
 *
 * Append `sql` at the very end of the WHERE clause and `params` immediately
 * before the trailing `LIMIT ?` bind (or after any other binds when there is no
 * LIMIT). A missing/legacy value defaults to `public`.
 */
export function visibilityFilter(currentUserId: string | null | undefined): {
  sql: string;
  params: string[];
} {
  if (!currentUserId) {
    return {
      sql: `AND COALESCE(p.visibility, 'public') IN ('public', 'unlisted')`,
      params: [],
    };
  }
  return {
    sql: `AND (
      COALESCE(p.visibility, 'public') IN ('public', 'unlisted')
      OR (COALESCE(p.visibility, 'public') = 'private' AND (
        p.user_id = ? OR p.visibility_root_author_id = ? OR EXISTS (
          SELECT 1 FROM follows
          WHERE follower_id = ? AND followee_id = COALESCE(p.visibility_root_author_id, p.user_id)
        ) OR EXISTS (
          SELECT 1 FROM ap_following f
          WHERE f.local_user_id = ? AND f.target_actor_url = p.actor_id AND f.status = 'accepted'
        )
      ))
      OR (COALESCE(p.visibility, 'public') = 'direct' AND (
        p.user_id = ? OR (
          json_valid(p.mentions) AND EXISTS (
            SELECT 1 FROM json_each(p.mentions) WHERE json_extract(value, '$.user_id') = ?
          )
        )
      ))
    )`,
    params: [currentUserId, currentUserId, currentUserId, currentUserId, currentUserId, currentUserId],
  };
}

/**
 * Re-apply the visibility rule to an already-fetched list of posts. Used for
 * user-agnostic KV cache hits (trending, search, games), where the rows were
 * fetched for a different viewer and possibly before a moderation action.
 * Publication state must be rechecked as well or a hidden/unpublished post
 * could still be served straight from the cache. Fails closed if the lookup
 * fails.
 */
export async function filterVisiblePosts(
  db: D1Database,
  currentUserId: string | null | undefined,
  posts: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  const ids = posts.map((post) => String(post.id ?? '')).filter(Boolean);
  if (ids.length === 0) return [];
  const { sql, params } = visibilityFilter(currentUserId);
  const result = await db
    .prepare(
      `SELECT p.id FROM posts p WHERE p.id IN (${ids.map(() => '?').join(',')}) AND p.status = 'published' AND p.hidden = 0 ${sql}`,
    )
    .bind(...ids, ...params)
    .all<{ id: string }>();
  if (!result.success) return [];
  const allowed = new Set((result.results ?? []).map((row) => row.id));
  return posts.filter((post) => allowed.has(String(post.id)));
}

export async function enrichFeedPosts(
  posts: PostRow[],
  db: D1Database,
  currentUserId?: string | null,
  env?: FederationEnv | null,
): Promise<void> {
  if (posts.length === 0) return;

  // These batch lookups update separate fields, so overlap their D1 latency.
  await Promise.all([
    (async () => {
      if (!currentUserId) return;
      const postIds = posts.map((post) => String(post.id));
      const { freshed, reloaded, bookmarked } = await batchGetFreshAndBookmarkStatus(db, currentUserId, postIds);
      posts.forEach((post) => {
        post.is_freshed = freshed.has(post.id);
        post.is_reloaded = reloaded.has(post.id);
        post.is_bookmarked = bookmarked.has(post.id);
      });
    })(),
    enrichPostsWithPolls(posts, db, currentUserId),
    enrichPostsWithQuotes(posts, db, currentUserId),
    enrichPostsWithAttachments(posts, db),
    enrichPostsWithReactions(posts, db, currentUserId),
  ]);
  await enrichPostsWithRemoteAuthors(posts as Array<Record<string, unknown>>, db);
  // Response-only: the DB and any shared cache keep the 200-character preview.
  await hydrateRemotePostTexts(posts, env);
}

export async function autoRestoreIfEligible(db: D1Database, postId: string): Promise<void> {
  try {
    const now = new Date().toISOString();
    const result = await db
      .prepare(
        `SELECT id FROM counter_notifications
         WHERE post_id = ? AND status = 'pending' AND restore_at IS NOT NULL AND restore_at <= ?`,
      )
      .bind(postId, now)
      .first();

    if (result) {
      await db.prepare('UPDATE posts SET hidden = 0 WHERE id = ?').bind(postId).run();
      await db
        .prepare("UPDATE counter_notifications SET status = ? WHERE post_id = ? AND status = 'pending'")
        .bind('auto_restored', postId)
        .run();
      console.log(`Auto-restored post ${postId} after counter-notification period`);
    }
  } catch (err) {
    console.error('Auto-restore check failed:', err);
  }
}

// POST /api/posts/:id/counter-notice - file a DMCA counter-notification (protected)
