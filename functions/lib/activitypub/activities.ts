import { actorUrl } from './actor.ts';
import { activityContext, audienceEntries, PUBLIC_COLLECTION } from './context.ts';
import { normalizeReactionEmoji, REMOTE_LIKE_EMOJI } from './reactions.ts';

/**
 * Builders for the activities Flaxia sends.
 *
 * Every activity carries a stable, dereferenceable id and the same
 * `@context`, so peers can deduplicate deliveries and resolve the object of an
 * `Undo` (which references the activity it retracts).
 */

export interface ActivityAudience {
  to?: string[];
  cc?: string[];
}

export interface ActorIdentity {
  username: string;
}

function actorOf(baseUrl: string, username: string): string {
  return actorUrl(baseUrl, username);
}

function activityId(baseUrl: string, type: string, unique: string): string {
  return `${baseUrl}/activities/${type.toLowerCase()}-${unique}`;
}

/** Follow a remote actor. */
export function buildFollowActivity(
  baseUrl: string,
  username: string,
  targetActorUrl: string,
  unique: string,
): Record<string, unknown> {
  return {
    '@context': activityContext(),
    id: activityId(baseUrl, 'Follow', unique),
    type: 'Follow',
    actor: actorOf(baseUrl, username),
    object: targetActorUrl,
    to: [targetActorUrl],
  };
}

/** Accept an incoming follow request. */
export function buildAcceptActivity(
  baseUrl: string,
  username: string,
  followActivity: Record<string, unknown>,
  unique: string,
): Record<string, unknown> {
  const target = typeof followActivity.actor === 'string' ? followActivity.actor : '';
  return {
    '@context': activityContext(),
    id: activityId(baseUrl, 'Accept', unique),
    type: 'Accept',
    actor: actorOf(baseUrl, username),
    object: followActivity,
    to: target ? [target] : [],
  };
}

/** Reject an incoming follow request. */
export function buildRejectActivity(
  baseUrl: string,
  username: string,
  followActivity: Record<string, unknown>,
  unique: string,
): Record<string, unknown> {
  const target = typeof followActivity.actor === 'string' ? followActivity.actor : '';
  return {
    '@context': activityContext(),
    id: activityId(baseUrl, 'Reject', unique),
    type: 'Reject',
    actor: actorOf(baseUrl, username),
    object: followActivity,
    to: target ? [target] : [],
  };
}

/**
 * Like an object (a post of another instance).
 *
 * `content` and `_misskey_reaction` carry the stamp for Misskey, which renders
 * a Like as the given reaction. Mastodon ignores both unknown fields and sees
 * an ordinary Like. The default heart keeps the existing Fresh behaviour.
 */
export function buildLikeActivity(
  baseUrl: string,
  username: string,
  objectUrl: string,
  unique: string,
  audience: ActivityAudience = {},
  reaction?: string,
): Record<string, unknown> {
  const emoji = normalizeReactionEmoji(reaction) ?? REMOTE_LIKE_EMOJI;
  return {
    '@context': activityContext(),
    id: activityId(baseUrl, 'Like', unique),
    type: 'Like',
    actor: actorOf(baseUrl, username),
    object: objectUrl,
    content: emoji,
    _misskey_reaction: emoji,
    // A Like of a remote note is addressed to that note. A Like of a local
    // post follows the post's audience instead, so peers can place it in the
    // same timeline as the original Create.
    to: audience.to ?? [objectUrl],
    cc: audience.cc ?? [],
  };
}

/** Boost (announce) an object. */
export function buildAnnounceActivity(
  baseUrl: string,
  username: string,
  objectUrl: string,
  unique: string,
  audience: ActivityAudience = {},
): Record<string, unknown> {
  return {
    '@context': activityContext(),
    id: activityId(baseUrl, 'Announce', unique),
    type: 'Announce',
    actor: actorOf(baseUrl, username),
    object: objectUrl,
    published: new Date().toISOString(),
    to: audience.to ?? [PUBLIC_COLLECTION],
    cc: audience.cc ?? [],
  };
}

/** Retract a previous activity (follow, like, announce, block). */
export function buildUndoActivity(
  baseUrl: string,
  username: string,
  object: Record<string, unknown>,
  unique: string,
  audience: ActivityAudience = {},
): Record<string, unknown> {
  // An Undo has to reach the same audience as the activity it retracts:
  // dropping `cc` (or the actor URL) leaves peers with a stale follow/like.
  const inheritedTo = audienceEntries(object.to);
  const inheritedCc = audienceEntries(object.cc);
  const originalActor = typeof object.actor === 'string' ? object.actor : null;
  const target = typeof object.object === 'string' ? object.object : null;
  const to = [
    ...new Set([
      ...(audience.to ?? inheritedTo),
      ...inheritedTo,
      ...(target ? [target] : []),
      ...(originalActor ? [originalActor] : []),
    ]),
  ];
  const cc = [...new Set([...(audience.cc ?? inheritedCc), ...inheritedCc])];
  return {
    '@context': activityContext(),
    id: activityId(baseUrl, 'Undo', unique),
    type: 'Undo',
    actor: actorOf(baseUrl, username),
    object,
    to,
    cc,
  };
}

/** Delete an object (a post of this instance). */
export function buildDeleteActivity(
  baseUrl: string,
  username: string,
  objectId: string,
  unique: string,
  audience: ActivityAudience = {},
): Record<string, unknown> {
  const actor = actorOf(baseUrl, username);
  return {
    '@context': activityContext(),
    id: activityId(baseUrl, 'Delete', unique),
    type: 'Delete',
    actor,
    object: {
      id: objectId,
      type: 'Tombstone',
      formerType: 'Note',
    },
    to: audience.to ?? [PUBLIC_COLLECTION],
    cc: audience.cc ?? [],
  };
}

/** Update the actor document (profile changes). */
export function buildUpdateActivity(
  baseUrl: string,
  username: string,
  object: Record<string, unknown>,
  unique: string,
  audience: ActivityAudience = {},
): Record<string, unknown> {
  return {
    '@context': activityContext(),
    id: activityId(baseUrl, 'Update', unique),
    type: 'Update',
    actor: actorOf(baseUrl, username),
    object,
    to: audience.to ?? [PUBLIC_COLLECTION],
    cc: audience.cc ?? [],
  };
}

/** Block a remote actor. */
export function buildBlockActivity(
  baseUrl: string,
  username: string,
  targetActorUrl: string,
  unique: string,
): Record<string, unknown> {
  return {
    '@context': activityContext(),
    id: activityId(baseUrl, 'Block', unique),
    type: 'Block',
    actor: actorOf(baseUrl, username),
    object: targetActorUrl,
    to: [targetActorUrl],
  };
}
