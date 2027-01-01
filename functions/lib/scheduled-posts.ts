/**
 * Scheduled post publisher.
 *
 * The due queue is drained lazily from the timeline read path and from the
 * worker crons. Each post is claimed with a conditional UPDATE so two callers
 * can never publish the same post twice, then the delayed publish side effects
 * run best-effort and independently: one failing notification, delivery, or
 * embedding job must not leave the post unpublished or block other posts.
 */
import { nanoid } from 'nanoid';
import type { PostVisibility } from '../../shared/types/post.ts';
import type { Bindings } from '../api/types.ts';
import { deliverToFollowers, deliverToInbox, resolveActorInbox } from './activitypub/delivery.ts';
import { buildCreateActivity, buildNoteObject, loadNoteAttachments } from './activitypub/note.ts';
import { parseAttachmentKey } from './attachments.ts';
import { embedPost, isImageKey, type PostMediaInput, screenPostImages, tagPost } from './crowd.ts';
import { extractGameDescription } from './game-metadata.ts';
import { visibilityFilter } from './post-visibility-filter.ts';
import { quoteNotificationDecision } from './quote-notification.ts';
import { copyHtmlToWvfs, extractZipToR2 } from './wvfs-zip-server.ts';

export interface ScheduledPostsEnv {
  DB: Bindings['DB'];
  BASE_URL: string;
  BUCKET?: Bindings['BUCKET'];
  AP_DELIVERY_QUEUE?: Bindings['AP_DELIVERY_QUEUE'];
  ENVIRONMENT?: string;
  AP_ALLOWED_PRIVATE_PEERS?: string;
  AP_DIRECT_DELIVERY?: string;
  CACHE?: Bindings['CACHE'];
  CROWD_ORCHESTRATOR_URL?: string;
  CROWD_API_KEY?: string;
  CROWD_WEBHOOK_SECRET?: string;
  CROWD_WEBHOOK_SIGNING_SECRET?: string;
  CROWD_SCREENING_DISABLED?: string;
  CROWD_SCAN_FILE_SOURCES?: string;
  FILE_SCAN_CLAMAV_IMAGE?: string;
  FILE_SCAN_VIDEO_PHASH_IMAGE?: string;
  CROWD_MAX_PAYLOAD_BYTES?: string;
  WEB_EMBEDDINGS_ENABLED?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  FCM_SERVER_KEY?: string;
  NOTIFICATION_STREAM?: Bindings['NOTIFICATION_STREAM'];
}

interface PublishablePost {
  id: string;
  user_id: string;
  username: string;
  text: string;
  created_at: string;
  mentions: string | null;
  visibility: PostVisibility | null;
  gif_key: string | null;
  payload_key: string | null;
  swf_key: string | null;
  thumbnail_key: string | null;
  quoted_post_id: string | null;
}

interface AuthorRow {
  id: string;
  username: string;
  display_name: string | null;
}

interface MentionRow {
  username?: string;
  user_id?: string;
  url?: string;
  domain?: string;
}

const VISIBILITIES = new Set<PostVisibility>(['public', 'unlisted', 'private', 'direct']);

function parseVisibility(value: string | null | undefined): PostVisibility {
  return value && VISIBILITIES.has(value as PostVisibility) ? (value as PostVisibility) : 'public';
}

function parseMentions(raw: string | null): MentionRow[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MentionRow[]) : [];
  } catch {
    return [];
  }
}

/**
 * Publish every due scheduled post (up to 20 per call).
 *
 * Returns the number of posts that transitioned from scheduled to published.
 */
export async function publishDueScheduledPosts(
  env: ScheduledPostsEnv,
  now: string = new Date().toISOString(),
): Promise<number> {
  const due = await env.DB.prepare(
    `SELECT id FROM posts
     WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ?
     ORDER BY scheduled_at ASC LIMIT 20`,
  )
    .bind(now)
    .all<{ id: string }>();

  let published = 0;
  for (const row of due.results ?? []) {
    try {
      // Recheck the cutoff in the claim UPDATE: the row may have been
      // rescheduled into the future since the due SELECT above.
      if (await publishScheduledPost(env, row.id, undefined, now)) published++;
    } catch (error) {
      console.error(`Failed to publish scheduled post ${row.id}:`, error);
    }
  }
  return published;
}

/**
 * Publish one scheduled post immediately.
 *
 * When `userId` is supplied the claim also requires that the caller owns the
 * post. Returns false when the row was missing, already published, or not
 * owned by the caller.
 */
export async function publishScheduledPostNow(
  env: ScheduledPostsEnv,
  postId: string,
  userId?: string,
): Promise<boolean> {
  return publishScheduledPost(env, postId, userId);
}

/**
 * Claim and publish a scheduled row.
 *
 * When `dueBefore` is supplied the claim also requires `scheduled_at <= dueBefore`
 * so a stale due selection cannot publish a post rescheduled after the cutoff.
 */
export async function publishScheduledPost(
  env: ScheduledPostsEnv,
  postId: string,
  userId?: string,
  dueBefore?: string,
): Promise<boolean> {
  const publishedAt = new Date().toISOString();
  const sql = `UPDATE posts SET status = 'published', created_at = ?
    WHERE id = ? AND status = 'scheduled'${userId ? ' AND user_id = ?' : ''}${dueBefore ? ' AND scheduled_at IS NOT NULL AND scheduled_at <= ?' : ''}`;
  const bindings: string[] = [publishedAt, postId];
  if (userId) bindings.push(userId);
  if (dueBefore) bindings.push(dueBefore);
  const result = await env.DB.prepare(sql)
    .bind(...bindings)
    .run();
  if (!result.success || (result.meta?.changes ?? 0) === 0) return false;

  await runPublishSideEffects(env, postId);
  return true;
}

async function runPublishSideEffects(env: ScheduledPostsEnv, postId: string): Promise<void> {
  const post = await env.DB.prepare(
    `SELECT id, user_id, username, text, created_at, mentions, visibility, gif_key, payload_key, swf_key, thumbnail_key, quoted_post_id
     FROM posts WHERE id = ?`,
  )
    .bind(postId)
    .first<PublishablePost>();
  if (!post) return;

  const author = await env.DB.prepare('SELECT id, username, display_name FROM users WHERE id = ?')
    .bind(post.user_id)
    .first<AuthorRow>();
  const visibility = parseVisibility(post.visibility);
  const quotedAuthor = post.quoted_post_id
    ? await env.DB.prepare('SELECT user_id FROM posts WHERE id = ?')
        .bind(post.quoted_post_id)
        .first<{ user_id: string }>()
    : null;
  const quotedAuthorId = quotedAuthor?.user_id ?? null;

  try {
    await notifyMentionRecipients(env, post, author, visibility, quotedAuthorId);
  } catch (error) {
    console.error(`Scheduled mention notifications failed for post ${postId}:`, error);
  }
  try {
    await notifyQuotedAuthor(env, post, author, visibility, quotedAuthorId);
  } catch (error) {
    console.error(`Scheduled quote notification failed for post ${postId}:`, error);
  }
  try {
    await deliverActivityPub(env, post, author, visibility);
  } catch (error) {
    console.error(`Scheduled ActivityPub delivery failed for post ${postId}:`, error);
  }
  try {
    await runContentJobs(env, post);
  } catch (error) {
    console.error(`Scheduled content jobs failed for post ${postId}:`, error);
  }
}

async function notifyMentionRecipients(
  env: ScheduledPostsEnv,
  post: PublishablePost,
  author: AuthorRow | null,
  visibility: PostVisibility,
  quotedAuthorId: string | null,
): Promise<void> {
  const mentionData = parseMentions(post.mentions);
  const seenUserIds = new Set<string>();
  for (const mention of mentionData) {
    const mentionUserId = mention.user_id;
    if (typeof mentionUserId !== 'string' || !mentionUserId) continue;
    if (mentionUserId === post.user_id) continue;
    // The quoted post author gets the dedicated quote notification below.
    if (mentionUserId === quotedAuthorId) continue;
    if (seenUserIds.has(mentionUserId)) continue;
    seenUserIds.add(mentionUserId);

    // A mention does not grant read access to a followers-only post.
    const { sql, params } = visibilityFilter(mentionUserId);
    const readable = await env.DB.prepare(`SELECT p.id FROM posts p WHERE p.id = ? ${sql}`)
      .bind(post.id, ...params)
      .first<{ id: string }>();
    if (!readable) continue;

    await env.DB.prepare('INSERT INTO notifications (id, user_id, type, post_id, actor_id) VALUES (?, ?, ?, ?, ?)')
      .bind(nanoid(), mentionUserId, 'mention', post.id, post.user_id)
      .run();
    const { sendPushToAll } = await import('./notify.ts');
    const preview = visibility === 'private' || visibility === 'direct' ? '' : post.text || '';
    await sendPushToAll(
      env,
      mentionUserId,
      'mention',
      author?.username,
      author?.display_name ?? undefined,
      preview,
      post.id,
    ).catch((error) => console.error(`Scheduled mention push failed for ${post.id}:`, error));
  }
}

async function notifyQuotedAuthor(
  env: ScheduledPostsEnv,
  post: PublishablePost,
  author: AuthorRow | null,
  visibility: PostVisibility,
  quotedAuthorId: string | null,
): Promise<void> {
  if (!post.quoted_post_id || !quotedAuthorId || quotedAuthorId === post.user_id) return;
  const { sql, params } = visibilityFilter(quotedAuthorId);
  const readable = await env.DB.prepare(`SELECT p.id FROM posts p WHERE p.id = ? ${sql}`)
    .bind(post.id, ...params)
    .first<{ id: string }>();
  const decision = quoteNotificationDecision(visibility, Boolean(readable), post.text || '');
  if (!decision.notify) return;

  await env.DB.prepare('INSERT INTO notifications (id, user_id, type, post_id, actor_id) VALUES (?, ?, ?, ?, ?)')
    .bind(nanoid(), quotedAuthorId, 'quote', post.id, post.user_id)
    .run();
  const { sendPushToAll } = await import('./notify.ts');
  await sendPushToAll(
    env,
    quotedAuthorId,
    'quote',
    author?.username,
    author?.display_name ?? undefined,
    decision.pushPreview,
    post.id,
  ).catch((error) => console.error(`Scheduled quote push failed for ${post.id}:`, error));
}

async function deliverActivityPub(
  env: ScheduledPostsEnv,
  post: PublishablePost,
  author: AuthorRow | null,
  visibility: PostVisibility,
): Promise<void> {
  if (!author) return;

  // Mentioned accounts are addressed directly; everyone else is via followers.
  const mentions: Array<{ username: string; url?: string; domain?: string }> = [];
  const remoteMentions: string[] = [];
  for (const mention of parseMentions(post.mentions)) {
    if (!mention?.username) continue;
    mentions.push({
      username: mention.username,
      ...(mention.domain ? { domain: mention.domain } : {}),
      ...(mention.url ? { url: mention.url } : { url: `${env.BASE_URL}/api/actors/${mention.username}` }),
    });
    if (mention.domain && mention.url) remoteMentions.push(mention.url);
  }

  const note = buildNoteObject(
    {
      id: post.id,
      text: post.text,
      created_at: post.created_at,
      visibility,
      mentions,
      attachments: await loadNoteAttachments(env.DB, post.id, env.BASE_URL, post),
    },
    author,
    env.BASE_URL,
    { followersUrl: `${env.BASE_URL}/api/actors/${author.username}/followers` },
  );
  const activity = buildCreateActivity(note, author, env.BASE_URL);

  if (visibility === 'direct') {
    // Direct posts must never fan out to all followers: only mentioned actors.
    for (const actorUrl of new Set(remoteMentions)) {
      const inbox = await resolveActorInbox(env, actorUrl);
      if (inbox) await deliverToInbox(env, { inboxUrl: inbox, username: author.username, activity });
    }
  } else {
    await deliverToFollowers(env, { userId: post.user_id, username: author.username, activity });
  }
}

async function loadPublicationMedia(
  env: ScheduledPostsEnv,
  post: PublishablePost,
  postId: string,
): Promise<PostMediaInput> {
  const imageKeys = [
    ...(isImageKey(post.gif_key) ? [post.gif_key] : []),
    ...(isImageKey(post.thumbnail_key) ? [post.thumbnail_key] : []),
  ];
  let audioKey: string | undefined;
  let videoKey: string | undefined;

  const attachmentRows =
    (
      await env.DB.prepare('SELECT r2_key, kind FROM post_attachments WHERE post_id = ? ORDER BY position ASC')
        .bind(postId)
        .all<{ r2_key: string; kind: string }>()
    ).results ?? [];
  for (const row of attachmentRows) {
    if (row.kind === 'image') imageKeys.push(row.r2_key);
    else if (row.kind === 'audio' && !audioKey) audioKey = row.r2_key;
    else if (row.kind === 'video' && !videoKey) videoKey = row.r2_key;
  }

  const poll = await env.DB.prepare('SELECT image_key FROM polls WHERE post_id = ?')
    .bind(postId)
    .first<{ image_key: string | null }>();
  if (poll?.image_key && parseAttachmentKey(poll.image_key)?.kind === 'image') {
    imageKeys.push(poll.image_key);
  }

  return { imageKeys, audioKey, videoKey };
}

async function runContentJobs(env: ScheduledPostsEnv, post: PublishablePost): Promise<void> {
  const postId = post.id;
  const media = await loadPublicationMedia(env, post, postId);
  const hasMedia = (media.imageKeys?.length ?? 0) > 0 || Boolean(media.audioKey) || Boolean(media.videoKey);

  try {
    await embedPost(env.DB, env, postId, post.text, hasMedia ? media : undefined);
  } catch (error) {
    console.error(`Scheduled embed failed for post ${postId}:`, error);
  }
  try {
    await tagPost(env.DB, env, postId, post.text, hasMedia ? media : undefined);
  } catch (error) {
    console.error(`Scheduled AI tag failed for post ${postId}:`, error);
  }
  try {
    await screenPostImages(env.DB, env, postId, media.imageKeys ?? []);
  } catch (error) {
    console.error(`Scheduled NSFW screen failed for post ${postId}:`, error);
  }

  const bucket = env.BUCKET;
  const payloadKey = post.payload_key;
  if (!bucket || !payloadKey) return;
  if (payloadKey.endsWith('.zip') || payloadKey.endsWith('.html')) {
    try {
      await extractGameDescription(bucket, env.DB, payloadKey, postId);
    } catch (error) {
      console.error(`Scheduled game description failed for post ${postId}:`, error);
    }
  }
  try {
    if (payloadKey.endsWith('.zip')) await extractZipToR2(bucket, payloadKey, postId);
    else if (payloadKey.endsWith('.html')) await copyHtmlToWvfs(bucket, payloadKey, postId);
  } catch (error) {
    console.error(`Scheduled game pre-extraction failed for post ${postId}:`, error);
  }
}
