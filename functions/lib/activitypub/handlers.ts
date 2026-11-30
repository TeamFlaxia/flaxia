import { buildAcceptActivity } from './activities.ts';
import { actorUrl, noteUrl } from './actor.ts';
import { deliverToInbox } from './delivery.ts';
import { type FederationEnv, resolveRemoteActor } from './fetch.ts';
import { actorSignOptions } from './keys.ts';
import { handleMove } from './move.ts';

export { REMOTE_LIKE_EMOJI } from './reactions.ts';

/**
 * Processing of the activities this instance receives.
 *
 * The handlers only ever trust the actor that signed the request: the
 * activity is attributed to the verified actor and an activity may not act on
 * behalf of somebody else. Every activity is claimed once, so a delivery that
 * is retried does not create the same follower or like twice.
 */

export interface HandlerEnv extends FederationEnv {
  DB: D1Database;
  BASE_URL: string;
  AP_DELIVERY_QUEUE?: Queue;
}

export interface IncomingActivity {
  activity: Record<string, unknown>;
  actorId: string;
  /** Local account the activity was addressed to. */
  username: string;
}

function objectOf(activity: Record<string, unknown>): Record<string, unknown> | null {
  const object = activity.object;
  if (typeof object === 'string') return { id: object };
  if (typeof object === 'object' && object !== null) return object as Record<string, unknown>;
  return null;
}

function activityType(activity: Record<string, unknown>): string {
  return typeof activity.type === 'string' ? activity.type : '';
}

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function randomPostId(): string {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const values = new Uint8Array(10);
  crypto.getRandomValues(values);
  let result = '';
  for (let i = 0; i < 10; i++) result += alphabet[values[i] % alphabet.length];
  return result;
}

/** Local post id of a note URL of this instance, or null. */
export function localPostIdFromNoteUrl(url: unknown, baseUrl: string): string | null {
  if (typeof url !== 'string') return null;
  let parsed: URL;
  let base: URL;
  try {
    parsed = new URL(url);
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  if (parsed.origin !== base.origin) return null;
  // Peers may echo either the legacy path or the canonical /api path. Accept
  // both so replies, likes and deletes still resolve to the local post.
  const match = parsed.pathname.match(/^\/(?:api\/)?notes\/([^/]+)$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

async function localUserId(env: HandlerEnv, username: string): Promise<string | null> {
  const user = await env.DB.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE')
    .bind(username)
    .first<{ id: string }>();
  return user?.id ?? null;
}

/** True when the local account has blocked the remote actor. */
async function isBlocked(env: HandlerEnv, localUserId: string, actorId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    'SELECT 1 AS blocked FROM ap_blocks WHERE local_user_id = ? AND actor_url = ? LIMIT 1',
  )
    .bind(localUserId, actorId)
    .first<{ blocked: number }>();
  return Boolean(row);
}

/**
 * Claim an activity.
 *
 * Returns false when the activity was already processed. The claim is
 * released again when processing fails, so a retried delivery is not lost.
 */
async function claimActivity(env: HandlerEnv, activity: Record<string, unknown>): Promise<boolean> {
  const activityId = typeof activity.id === 'string' ? activity.id : null;
  if (!activityId) return true;
  const result = await env.DB.prepare('INSERT OR IGNORE INTO ap_activities (activity_id) VALUES (?)')
    .bind(activityId)
    .run();
  if ((result.meta?.changes ?? 0) > 0) return true;
  const existing = await env.DB.prepare('SELECT activity_id FROM ap_activities WHERE activity_id = ?')
    .bind(activityId)
    .first<{ activity_id: string }>();
  if (!existing) return true;
  return false;
}

async function releaseActivity(env: HandlerEnv, activity: Record<string, unknown>): Promise<void> {
  const activityId = typeof activity.id === 'string' ? activity.id : null;
  if (!activityId) return;
  await env.DB.prepare('DELETE FROM ap_activities WHERE activity_id = ?').bind(activityId).run();
}

/**
 * Process one received activity.
 */
export async function handleIncomingActivity(env: HandlerEnv, incoming: IncomingActivity): Promise<void> {
  const { activity, actorId, username } = incoming;
  const type = activityType(activity);

  const claimed = await claimActivity(env, activity);
  if (!claimed) {
    console.log(`Skipping already processed activity: ${activity.id ?? type}`);
    return;
  }

  try {
    switch (type) {
      case 'Create':
        await handleCreate(env, activity, actorId, username);
        break;
      case 'Follow':
        await handleFollow(env, activity, actorId, username);
        break;
      case 'Accept':
        await handleAccept(env, activity, actorId, username);
        break;
      case 'Reject':
        await handleReject(env, activity, actorId, username);
        break;
      case 'Like':
        await handleLike(env, activity, actorId, username);
        break;
      case 'Announce':
        await handleAnnounce(env, activity, actorId, username);
        break;
      case 'Undo':
        await handleUndo(env, activity, actorId, username);
        break;
      case 'Block':
        await handleBlock(env, activity, actorId, username);
        break;
      case 'Move':
        await handleMove(env, activity, actorId, username);
        break;
      default:
        console.log(`Unsupported ActivityPub activity: ${type}`);
    }
  } catch (error: unknown) {
    await releaseActivity(env, activity);
    throw error;
  }
}

/**
 * Store a hidden mirror of an inbound Note.
 *
 * Remote content is never displayed: every read query is local-only. The row
 * exists only so outbound engagement (federated-actions.ts) can address the
 * original object and actor. No body, media, hashtags, mentions or
 * notifications are derived from the incoming Note.
 */
async function handleCreate(
  env: HandlerEnv,
  activity: Record<string, unknown>,
  actorId: string,
  username: string,
): Promise<void> {
  const object = objectOf(activity);
  if (!object || object.type !== 'Note') {
    console.log('Ignoring Create activity with non-Note object');
    return;
  }

  // The Note must be attributed to the signing actor; otherwise any holder of
  // a federated signing key could publish content under another actor's name.
  const attributedTo = object.attributedTo;
  const attributedMatch =
    typeof attributedTo === 'string'
      ? attributedTo === actorId
      : Array.isArray(attributedTo) && attributedTo.includes(actorId);
  if (!attributedMatch) {
    console.error('Note attributedTo does not match signing actor');
    return;
  }

  const userId = await localUserId(env, username);
  if (!userId) {
    console.error('User not found:', username);
    return;
  }

  if (await isBlocked(env, userId, actorId)) {
    console.error('Ignoring Create from a blocked actor:', actorId);
    return;
  }

  // Only actors the target user follows may be mirrored. A `sent` follow can
  // already receive posts from an auto-accepting instance; a rejected one cannot.
  const followRel = await env.DB.prepare(
    "SELECT id FROM ap_following WHERE local_user_id = ? AND target_actor_url = ? AND status != 'rejected'",
  )
    .bind(userId, actorId)
    .first();
  if (!followRel) {
    console.error('Ignoring Create from an actor the user does not follow:', actorId);
    return;
  }

  // The object id must live on the actor's origin (prevents id spoofing) and is
  // the only useful field of the mirror: outbound Likes address this object.
  const objectId = typeof object.id === 'string' ? object.id : null;
  if (!objectId) {
    console.error('Note missing object id');
    return;
  }
  try {
    if (new URL(objectId).origin !== new URL(actorId).origin) {
      console.error('Note id origin does not match the actor:', objectId);
      return;
    }
  } catch {
    console.error('Note id is not a URL:', objectId);
    return;
  }

  // The Note is the post identity even if resent under another activity id.
  const existingNote = await env.DB.prepare('SELECT id FROM posts WHERE ap_object_id = ? LIMIT 1')
    .bind(objectId)
    .first();
  if (existingNote) {
    console.log('Note already mirrored:', objectId);
    return;
  }

  const postId = randomPostId();
  // `user_id = ''` and `actor_id` keep this row off every local profile and
  // feed. The empty text has no remote content to display or hydrate.
  await env.DB.prepare(`
    INSERT INTO posts (id, user_id, username, text, hashtags, mentions, status, actor_id, ap_object_id, created_at)
    VALUES (?, '', ?, '', '[]', '[]', 'published', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  `)
    .bind(postId, actorId, actorId, objectId)
    .run();

  console.log('Remote Note mirrored (not displayed):', postId);
}

async function handleFollow(
  env: HandlerEnv,
  activity: Record<string, unknown>,
  actorId: string,
  username: string,
): Promise<void> {
  const followerUserId = await localUserId(env, username);
  if (!followerUserId) {
    console.error('User not found:', username);
    return;
  }

  if (await isBlocked(env, followerUserId, actorId)) {
    console.log('Ignoring Follow from a blocked actor:', actorId);
    return;
  }

  const existing = await env.DB.prepare(
    'SELECT id, inbox_url, shared_inbox_url FROM ap_followers WHERE local_user_id = ? AND actor_url = ?',
  )
    .bind(followerUserId, actorId)
    .first<{ id: string; inbox_url: string | null; shared_inbox_url: string | null }>();

  // The actor document carries the inbox the Accept has to be delivered to.
  // The request is signed: an instance that runs in secure mode only answers
  // a signed request.
  const actor = await resolveRemoteActor(actorId, env, await actorSignOptions(env.DB, env.BASE_URL, username));
  const inboxUrl = actor?.inbox ?? existing?.inbox_url ?? actorId;
  const sharedInboxUrl = actor?.sharedInbox ?? existing?.shared_inbox_url ?? null;

  if (existing) {
    // A repeated Follow means the previous Accept never reached the peer (or
    // the peer lost its state). Refresh the inbox and answer again: returning
    // here would leave the follow pending on the remote instance forever.
    await env.DB.prepare(
      "UPDATE ap_followers SET inbox_url = ?, shared_inbox_url = ?, status = 'accepted' WHERE id = ?",
    )
      .bind(inboxUrl, sharedInboxUrl, existing.id)
      .run();
  } else {
    await env.DB.prepare(`
      INSERT INTO ap_followers (id, local_user_id, actor_url, inbox_url, shared_inbox_url, username, domain, display_name, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'accepted', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    `)
      .bind(
        randomId(),
        followerUserId,
        actorId,
        inboxUrl,
        sharedInboxUrl,
        actor?.preferredUsername ?? null,
        actor?.domain ?? null,
        actor?.displayName ?? null,
      )
      .run();
  }

  if (actor) {
    await env.DB.prepare(`
      INSERT INTO ap_actors (actor_url, inbox_url, shared_inbox_url, public_key_pem, preferred_username, display_name, icon_url, domain, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(actor_url) DO UPDATE SET
        inbox_url = excluded.inbox_url,
        shared_inbox_url = excluded.shared_inbox_url,
        public_key_pem = excluded.public_key_pem,
        preferred_username = excluded.preferred_username,
        display_name = excluded.display_name,
        icon_url = excluded.icon_url,
        domain = excluded.domain,
        fetched_at = excluded.fetched_at
    `)
      .bind(
        actor.actorUrl,
        actor.inbox,
        actor.sharedInbox,
        actor.publicKeyPem,
        actor.preferredUsername,
        actor.displayName,
        actor.iconUrl,
        actor.domain,
      )
      .run();
  }

  if (!existing) {
    await notifyRemoteFollow(
      env,
      followerUserId,
      actorId,
      actor?.displayName ?? null,
      actor?.preferredUsername ?? null,
      actor?.domain ?? null,
    );
  }

  await sendAccept(env, username, activity, actorId, inboxUrl);
}

async function notifyRemoteFollow(
  env: HandlerEnv,
  localUserId: string,
  actorId: string,
  displayName: string | null,
  preferredUsername: string | null,
  domain: string | null,
): Promise<void> {
  try {
    await env.DB.prepare(`
      INSERT INTO notifications (id, user_id, type, post_id, actor_id, actor_data)
      VALUES (?, ?, 'ap_follow', '', ?, ?)
    `)
      .bind(
        randomId(),
        localUserId,
        actorId,
        JSON.stringify({
          username: preferredUsername ?? 'unknown',
          display_name: displayName ?? preferredUsername ?? 'Unknown User',
          domain: domain ?? 'unknown',
          actor_url: actorId,
        }),
      )
      .run();
  } catch (error) {
    console.error('Failed to create follow notification:', error);
  }
}

/**
 * Send the Accept of a follow request.
 *
 * The activity is queued instead of being delivered inline: a queued
 * delivery is retried and ends up in the dead letter queue when the remote
 * instance stays unreachable.
 */
async function sendAccept(
  env: HandlerEnv,
  username: string,
  followActivity: Record<string, unknown>,
  actorId: string,
  inboxUrl: string,
): Promise<void> {
  const key = await env.DB.prepare(`
    SELECT ak.private_key_pem FROM actor_keys ak JOIN users u ON u.id = ak.user_id WHERE u.username = ? COLLATE NOCASE
  `)
    .bind(username)
    .first<{ private_key_pem: string }>();
  if (!key?.private_key_pem) {
    console.error('No private key found for user:', username);
    return;
  }

  const accept = buildAcceptActivity(env.BASE_URL, username, followActivity, randomId());
  await deliverToInbox(env, { inboxUrl, username, activity: accept });
  console.log('Sent Accept to the follower:', actorId);
}

async function handleAccept(
  env: HandlerEnv,
  activity: Record<string, unknown>,
  actorId: string,
  username: string,
): Promise<void> {
  const object = objectOf(activity);
  if (!object || object.type !== 'Follow') {
    console.log('Ignoring Accept for non-Follow activity');
    return;
  }
  // The Accept refers to the Follow we sent: its object is the actor we
  // wanted to follow, not the actor that accepted the request. Only that
  // actor may accept it.
  const followActor = typeof object.object === 'string' ? object.object : object.actor;
  if (typeof followActor !== 'string') {
    console.error('Accept activity missing object actor');
    return;
  }
  if (followActor !== actorId) {
    console.warn('Ignoring Accept from a different actor');
    return;
  }

  const userId = await localUserId(env, username);
  if (!userId) return;

  await env.DB.prepare(
    `UPDATE ap_following SET status = 'accepted' WHERE local_user_id = ? AND target_actor_url = ? AND status != 'rejected'`,
  )
    .bind(userId, followActor)
    .run();
  console.log('Follow accepted from:', followActor);
}

async function handleReject(
  env: HandlerEnv,
  activity: Record<string, unknown>,
  actorId: string,
  username: string,
): Promise<void> {
  const object = objectOf(activity);
  if (!object || object.type !== 'Follow') {
    console.log('Ignoring Reject for non-Follow activity');
    return;
  }
  const followActor = typeof object.object === 'string' ? object.object : object.actor;
  if (typeof followActor !== 'string') return;
  if (followActor !== actorId) {
    console.warn('Ignoring Reject from a different actor');
    return;
  }

  const userId = await localUserId(env, username);
  if (!userId) return;

  await env.DB.prepare(`UPDATE ap_following SET status = 'rejected' WHERE local_user_id = ? AND target_actor_url = ?`)
    .bind(userId, followActor)
    .run();
  console.log('Follow rejected by:', followActor);
}

async function handleLike(
  env: HandlerEnv,
  activity: Record<string, unknown>,
  actorId: string,
  username: string,
): Promise<void> {
  const object = objectOf(activity);
  const objectUrl = object?.id;
  if (typeof objectUrl !== 'string') {
    console.error('Like activity missing object');
    return;
  }

  const postId = await resolveLikeTarget(env, objectUrl);
  if (!postId) {
    console.log('Liked object is not a local post:', objectUrl);
    return;
  }

  const post = await env.DB.prepare('SELECT id, user_id FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ id: string; user_id: string }>();
  if (!post) {
    console.log('Liked post not found:', postId);
    return;
  }
  if (post.user_id && (await isBlocked(env, post.user_id, actorId))) {
    console.log('Ignoring Like from a blocked actor:', actorId);
    return;
  }

  const inserted = await env.DB.prepare(`
    INSERT OR IGNORE INTO likes (id, post_id, user_id, actor_id, created_at)
    VALUES (?, ?, NULL, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  `)
    .bind(randomId(), postId, actorId)
    .run();
  const isNew = (inserted.meta?.changes ?? 0) > 0;

  if (!isNew) {
    console.log('Like already exists:', postId, actorId);
    return;
  }

  // `fresh_count` is the public Fresh number on the post card. It counts local
  // Fresh!s and remote Likes alike, so a Like received over ActivityPub has to
  // move the same counters as a local one (+2 hotness). INSERT OR IGNORE above
  // guarantees a replayed Like never increments them a second time.
  await env.DB.prepare(
    'UPDATE posts SET fresh_count = fresh_count + 1, engagement_hotness = engagement_hotness + 2.0 WHERE id = ?',
  )
    .bind(postId)
    .run();

  // The counter and the notification are separate effects of the same Like.
  // A hidden inbound mirror has no local owner, so it never notifies anyone.
  if (post.user_id) {
    try {
      // Idempotent: a delivered Like retried with a new activity id still
      // produces one notification per (post, actor).
      await env.DB.prepare(`
        INSERT INTO notifications (id, user_id, type, post_id, actor_id)
        SELECT ?, ?, 'ap_like', ?, ?
        WHERE NOT EXISTS (
          SELECT 1 FROM notifications WHERE user_id = ? AND post_id = ? AND type = 'ap_like' AND actor_id = ?
        )
      `)
        .bind(randomId(), post.user_id, postId, actorId, post.user_id, postId, actorId)
        .run();
    } catch (error) {
      console.error('Failed to create Like notification:', error);
    }
  }

  console.log('Like recorded:', postId, actorId);
}

/**
 * Find the local post an activity refers to.
 *
 * Both the URL of a local note and the ActivityPub object id of a post that
 * was received from another instance are accepted.
 */
async function resolveLikeTarget(env: HandlerEnv, objectUrl: string): Promise<string | null> {
  const local = localPostIdFromNoteUrl(objectUrl, env.BASE_URL);
  if (local) return local;
  const remote = await env.DB.prepare('SELECT id FROM posts WHERE ap_object_id = ?')
    .bind(objectUrl)
    .first<{ id: string }>();
  return remote?.id ?? null;
}

async function handleAnnounce(
  env: HandlerEnv,
  activity: Record<string, unknown>,
  actorId: string,
  username: string,
): Promise<void> {
  const object = objectOf(activity);
  const objectUrl = object?.id;
  if (typeof objectUrl !== 'string') {
    console.error('Announce activity missing object');
    return;
  }

  const postId = await resolveLikeTarget(env, objectUrl);
  if (!postId) {
    console.log('Announced object is not a local post:', objectUrl);
    return;
  }

  const post = await env.DB.prepare('SELECT id, user_id FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ id: string; user_id: string }>();
  if (!post) {
    console.log('Announced post not found:', postId);
    return;
  }
  if (post.user_id && (await isBlocked(env, post.user_id, actorId))) {
    console.log('Ignoring Announce from a blocked actor:', actorId);
    return;
  }

  const inserted = await env.DB.prepare(`
    INSERT OR IGNORE INTO shares (id, post_id, user_id, actor_id, created_at)
    VALUES (?, ?, NULL, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  `)
    .bind(randomId(), postId, actorId)
    .run();
  if ((inserted.meta?.changes ?? 0) === 0) {
    console.log('Share already exists:', postId, actorId);
    return;
  }

  await env.DB.prepare(
    'UPDATE posts SET reload_count = reload_count + 1, engagement_hotness = engagement_hotness + 3.0 WHERE id = ?',
  )
    .bind(postId)
    .run();

  // Announce notifications follow the unique share row. A replay is already
  // rejected above, and a hidden inbound mirror has no local owner to notify.
  if (post.user_id) {
    try {
      await env.DB.prepare('INSERT INTO notifications (id, user_id, type, post_id, actor_id) VALUES (?, ?, ?, ?, ?)')
        .bind(randomId(), post.user_id, 'ap_announce', postId, actorId)
        .run();
    } catch (error) {
      console.error('Failed to create Announce notification:', error);
    }
  }

  console.log('Share recorded:', postId, actorId);
}

async function handleUndo(
  env: HandlerEnv,
  activity: Record<string, unknown>,
  actorId: string,
  username: string,
): Promise<void> {
  const object = objectOf(activity);
  if (!object) {
    console.error('Undo activity missing object');
    return;
  }

  // The verified outer actor must own the activity being undone.
  if (activity.actor !== actorId || (object.actor !== undefined && object.actor !== actorId)) {
    console.warn('Ignoring Undo referring to a different actor');
    return;
  }

  switch (object.type) {
    case 'Like': {
      const objectUrl = typeof object.object === 'string' ? object.object : '';
      const postId = await resolveLikeTarget(env, objectUrl);
      if (postId) {
        // Only the actor that signed the Undo can retract its own Like. The
        // counters follow the row that was actually deleted, so an Undo from
        // another actor (or a replay) cannot decrement them.
        const removed = await env.DB.prepare('DELETE FROM likes WHERE post_id = ? AND actor_id = ?')
          .bind(postId, actorId)
          .run();
        if ((removed.meta?.changes ?? 0) > 0) {
          await env.DB.prepare(
            'UPDATE posts SET fresh_count = MAX(0, fresh_count - 1), engagement_hotness = MAX(0.0, engagement_hotness - 2.0) WHERE id = ?',
          )
            .bind(postId)
            .run();
          await env.DB.prepare("DELETE FROM notifications WHERE post_id = ? AND actor_id = ? AND type = 'ap_like'")
            .bind(postId, actorId)
            .run();
        }
        console.log('Like removed:', postId, actorId);
      }
      break;
    }
    case 'Announce': {
      const objectUrl = typeof object.object === 'string' ? object.object : '';
      const postId = await resolveLikeTarget(env, objectUrl);
      if (postId) {
        const removed = await env.DB.prepare('DELETE FROM shares WHERE post_id = ? AND actor_id = ?')
          .bind(postId, actorId)
          .run();
        if ((removed.meta?.changes ?? 0) > 0) {
          await env.DB.prepare(
            'UPDATE posts SET reload_count = MAX(0, reload_count - 1), engagement_hotness = MAX(0.0, engagement_hotness - 3.0) WHERE id = ?',
          )
            .bind(postId)
            .run();
          await env.DB.prepare("DELETE FROM notifications WHERE post_id = ? AND actor_id = ? AND type = 'ap_announce'")
            .bind(postId, actorId)
            .run();
        }
        console.log('Share removed:', postId, actorId);
      }
      break;
    }
    case 'Follow': {
      const userId = await localUserId(env, username);
      if (!userId) break;
      await env.DB.prepare('DELETE FROM ap_followers WHERE local_user_id = ? AND actor_url = ?')
        .bind(userId, actorId)
        .run();
      console.log('Follow removed:', actorId);
      break;
    }
    case 'Block': {
      const userId = await localUserId(env, username);
      if (!userId) break;
      await env.DB.prepare('DELETE FROM ap_blocks WHERE local_user_id = ? AND actor_url = ?')
        .bind(userId, actorId)
        .run();
      console.log('Block removed:', actorId);
      break;
    }
    default:
      console.log('Unknown undo object type:', object.type);
  }
}

async function handleBlock(
  env: HandlerEnv,
  activity: Record<string, unknown>,
  actorId: string,
  username: string,
): Promise<void> {
  const object = objectOf(activity);
  const target =
    typeof object?.id === 'string' ? object.id : typeof activity.object === 'string' ? activity.object : null;
  if (!target) return;
  const userId = await localUserId(env, username);
  if (!userId) return;
  // A Block from a remote actor means "I block you", not "block the target
  // you named". Record the sender as blocked; the target is the local actor
  // and storing it would put the user's own actor URL on their block list.
  await env.DB.prepare(`
    INSERT OR IGNORE INTO ap_blocks (id, local_user_id, actor_url, created_at)
    VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  `)
    .bind(randomId(), userId, actorId)
    .run();
  console.log('Block recorded from:', actorId, 'target:', target);
}

/** URLs of the local actor, exported for the delivery side. */
export function localActorUrl(baseUrl: string, username: string): string {
  return actorUrl(baseUrl, username);
}

/** URL of a local post, exported for the delivery side. */
export function localNoteUrl(baseUrl: string, postId: string): string {
  return noteUrl(baseUrl, postId);
}
