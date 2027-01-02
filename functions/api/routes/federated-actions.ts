/**
 * Reply to and boost a federated post from the Flaxia UI.
 *
 * Both actions are authenticated and only work on a mirrored public Note with
 * a remote object id. The activities are signed by the acting local account
 * and delivered to the remote author's inbox (cached inbox first, then one
 * SSRF-guarded actor fetch). Repeated replies reuse the client-supplied post
 * id; boosts are a single row per (post, actor), so neither action can be
 * replayed into duplicate deliveries. Actors blocked by the viewer are
 * rejected before any network activity happens.
 */
import { Hono } from 'hono';
import { nanoid } from 'nanoid';
import { buildAnnounceActivity, buildUndoActivity } from '../../lib/activitypub/activities.ts';
import { PUBLIC_COLLECTION } from '../../lib/activitypub/context.ts';
import { deliverToActorInbox, deliverToFollowers } from '../../lib/activitypub/delivery.ts';
import { buildCreateActivity, buildNoteObject } from '../../lib/activitypub/note.ts';
import { waitUntil } from '../../lib/notify.ts';
import { requireAuth } from '../helpers.ts';
import { type Bindings, bindingsFromContext, type Variables } from '../types.ts';
import { isValidPostId, postTextEntitlementError } from './posts/helpers.ts';

const federatedActions = new Hono<{ Bindings: Bindings; Variables: Variables }>();

export interface FederatedTarget {
  id: string;
  user_id: string;
  username: string;
  actor_id: string;
  ap_object_id: string;
  visibility: string | null;
  blocked: number;
}

/**
 * Load a remote post the viewer is allowed to act on. Local posts, hidden or
 * restricted posts and actors the viewer blocked never reach the activity
 * builders, so a request cannot turn an endpoint into an authenticated fetch
 * forwarder to an arbitrary URL.
 */
export async function loadFederatedTarget(
  env: Bindings,
  postId: string,
  viewerId: string,
): Promise<FederatedTarget | null> {
  const target = await env.DB.prepare(
    `SELECT p.id, p.user_id, p.username, p.actor_id, p.ap_object_id, p.visibility,
            CASE WHEN b.actor_url IS NULL THEN 0 ELSE 1 END AS blocked
     FROM posts p
     LEFT JOIN ap_blocks b ON b.local_user_id = ? AND b.actor_url = p.actor_id
     WHERE p.id = ? AND p.status = 'published' AND p.hidden = 0
       AND p.actor_id IS NOT NULL AND p.ap_object_id IS NOT NULL
       AND (p.visibility IN ('public', 'unlisted') OR p.visibility IS NULL)
     LIMIT 1`,
  )
    .bind(viewerId, postId)
    .first<FederatedTarget>();
  if (!target || target.blocked) return null;
  const localBlock = await env.DB.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
    .bind(viewerId, target.user_id)
    .first();
  return localBlock ? null : target;
}

/** Audience of a federated action: the remote author plus public/followers. */
function audience(env: Bindings, username: string, actorUrl: string) {
  return {
    to: [PUBLIC_COLLECTION, actorUrl],
    cc: [`${env.BASE_URL}/api/actors/${encodeURIComponent(username)}/followers`],
  };
}

/** Signed delivery to the original author and to the actor's own followers. */
function deliverActivity(
  c: Parameters<typeof waitUntil>[0],
  env: Bindings,
  targetActorUrl: string,
  userId: string,
  username: string,
  activity: Record<string, unknown>,
): void {
  waitUntil(
    c,
    async () => {
      await Promise.allSettled([
        deliverToActorInbox(env, { actorUrl: targetActorUrl, username, activity }),
        deliverToFollowers(env, { userId, username, activity }),
      ]);
    },
    'Failed to deliver federated action activity',
  );
}

federatedActions.post('/federated/posts/:id/reply', requireAuth, async (c) => {
  const env = bindingsFromContext(c);
  const user = c.get('user');
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const postId = c.req.param('id') ?? '';
  const body = (await c.req.json()) as { text?: unknown; visibility?: unknown; postId?: unknown };
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > 200) return c.json({ error: 'Text must be 1-200 characters' }, 422);
  const textError = await postTextEntitlementError(c, env.DB, user.id, text);
  if (textError) return textError;
  const visibility = body.visibility === 'unlisted' ? 'unlisted' : 'public';
  const target = await loadFederatedTarget(env, postId, user.id);
  if (!target) return c.json({ error: 'Remote post not found or blocked' }, 404);

  // A client-supplied id makes a retried submission a no-op. Another account
  // cannot reuse it to take over the reply row.
  const replyId = isValidPostId(body.postId) ? body.postId : crypto.randomUUID();
  const existing = await env.DB.prepare('SELECT id, user_id FROM posts WHERE id = ?')
    .bind(replyId)
    .first<{ id: string; user_id: string }>();
  if (existing) {
    if (existing.user_id !== user.id) return c.json({ error: 'Forbidden' }, 403);
    return c.json({ post: { id: existing.id }, created: false });
  }

  const createdAt = new Date().toISOString();
  const insert = await env.DB.prepare(
    `INSERT OR IGNORE INTO posts
      (id, user_id, username, text, hashtags, mentions, parent_id, root_id, depth,
       visibility, engagement_hotness, status, created_at)
     VALUES (?, ?, ?, ?, '[]', '[]', ?, ?, 1, ?, 1.0, 'published', ?)`,
  )
    .bind(replyId, user.id, user.username, text, target.id, target.id, visibility, createdAt)
    .run();
  if (!insert.success) return c.json({ error: 'Failed to create reply' }, 500);
  if ((insert.meta?.changes ?? 0) === 0) return c.json({ post: { id: replyId }, created: false });
  await env.DB.prepare('UPDATE posts SET reply_count = reply_count + 1 WHERE id = ?').bind(target.id).run();

  const noteUser = { id: user.id, username: user.username, display_name: user.display_name ?? null };
  const note = buildNoteObject(
    {
      id: replyId,
      text,
      created_at: createdAt,
      visibility,
      parent_id: target.id,
      replyTo: target.ap_object_id,
      mentions: [{ username: target.username.split('@')[0] ?? target.username, url: target.actor_id }],
    },
    noteUser,
    env.BASE_URL,
    { followersUrl: `${env.BASE_URL}/api/actors/${encodeURIComponent(user.username)}/followers` },
  );
  const activity = buildCreateActivity(note, noteUser, env.BASE_URL);
  // The original author is an explicit recipient in addition to the Note's
  // public/followers audience; peers use `to`/`cc` for notification routing.
  activity.to = [...(activity.to as string[]), target.actor_id];
  deliverActivity(c, env, target.actor_id, user.id, user.username, activity);
  return c.json({ post: { id: replyId }, created: true }, 201);
});

federatedActions.post('/federated/posts/:id/boost', requireAuth, async (c) => {
  const env = bindingsFromContext(c);
  const user = c.get('user');
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const target = await loadFederatedTarget(env, c.req.param('id') ?? '', user.id);
  if (!target) return c.json({ error: 'Remote post not found or blocked' }, 404);
  const existing = await env.DB.prepare('SELECT id FROM shares WHERE post_id = ? AND user_id = ?')
    .bind(target.id, user.id)
    .first<{ id: string }>();
  if (existing) return c.json({ boosted: true, share_id: existing.id, created: false });

  const shareId = nanoid();
  await env.DB.prepare(
    `INSERT INTO shares (id, post_id, user_id, actor_id, created_at)
     VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
  )
    .bind(shareId, target.id, user.id, `${env.BASE_URL}/api/actors/${user.username}`)
    .run();
  const result = await env.DB.prepare(
    'UPDATE posts SET reload_count = reload_count + 1 WHERE id = ? RETURNING reload_count',
  )
    .bind(target.id)
    .first<{ reload_count: number }>();
  const announce = buildAnnounceActivity(
    env.BASE_URL,
    user.username,
    target.ap_object_id,
    shareId,
    audience(env, user.username, target.actor_id),
  );
  deliverActivity(c, env, target.actor_id, user.id, user.username, announce);
  return c.json({ boosted: true, share_id: shareId, reload_count: result?.reload_count ?? 0, created: true }, 201);
});

federatedActions.delete('/federated/posts/:id/boost', requireAuth, async (c) => {
  const env = bindingsFromContext(c);
  const user = c.get('user');
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const target = await loadFederatedTarget(env, c.req.param('id') ?? '', user.id);
  if (!target) return c.json({ error: 'Remote post not found or blocked' }, 404);
  const existing = await env.DB.prepare('SELECT id FROM shares WHERE post_id = ? AND user_id = ?')
    .bind(target.id, user.id)
    .first<{ id: string }>();
  if (!existing) return c.json({ boosted: false, created: false });
  await env.DB.prepare('DELETE FROM shares WHERE id = ?').bind(existing.id).run();
  const result = await env.DB.prepare(
    'UPDATE posts SET reload_count = MAX(0, reload_count - 1) WHERE id = ? RETURNING reload_count',
  )
    .bind(target.id)
    .first<{ reload_count: number }>();
  const announce = buildAnnounceActivity(
    env.BASE_URL,
    user.username,
    target.ap_object_id,
    existing.id,
    audience(env, user.username, target.actor_id),
  );
  const undo = buildUndoActivity(env.BASE_URL, user.username, announce, nanoid());
  deliverActivity(c, env, target.actor_id, user.id, user.username, undo);
  return c.json({ boosted: false, reload_count: result?.reload_count ?? 0, created: false });
});

export default federatedActions;
