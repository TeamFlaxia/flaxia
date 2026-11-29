/**
 * Reaction interoperability helpers shared by inbound and outbound ActivityPub.
 *
 * Mastodon Likes carry no reaction, so they map to Flaxia's heart. Misskey
 * renders a reaction as a Like whose `content`/`_misskey_reaction` is either a
 * unicode emoji or a (possibly remote) `:shortcode:`; custom emoji may also be
 * described by an `Emoji` tag. Only those two shapes are ever persisted: an
 * untrusted string is never stored as a reaction, and HTML is stripped before
 * it is inspected.
 */
import { htmlToText } from './text.ts';

/** Emoji used when a Like carries no usable reaction (plain MIME/Like). */
export const REMOTE_LIKE_EMOJI = '❤️';

/** Upper bound for a reaction copied from an untrusted peer. */
const MAX_REACTION_LENGTH = 64;

/** Misskey shortcodes, with an optional remote instance suffix. */
const SHORTCODE_PATTERN = /^:[A-Za-z0-9_+-]+(?:@[A-Za-z0-9.-]+(?::\d+)?)?:$/;

/**
 * Components a unicode emoji sequence may contain. Digits, `#` and `*` are
 * only allowed as the base of a keycap sequence.
 */
const EMOJI_COMPONENT =
  /(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\uFE0F|\u200D|\u20E3|[\u{E0020}-\u{E007F}]|[0-9#*](?=\uFE0F?\u20E3))/gu;

function isUnicodeEmoji(value: string): boolean {
  const hasEmoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(value);
  return hasEmoji && value.replace(EMOJI_COMPONENT, '').length === 0;
}

/**
 * Validate and cap a reaction string. Returns null for anything that is not a
 * unicode emoji or a Misskey-style shortcode, so callers can fall back safely.
 */
export function normalizeReactionEmoji(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const plain = htmlToText(value).trim();
  if (!plain || plain.length > MAX_REACTION_LENGTH) return null;
  // Control characters, whitespace and stray markup cannot be part of either
  // accepted shape; the checks below are the only whitelist used.
  if (/[\p{Cc}\p{Zs}]/u.test(plain)) return null;
  return SHORTCODE_PATTERN.test(plain) || isUnicodeEmoji(plain) ? plain : null;
}

/** Reaction name from a Misskey custom-emoji tag, if one is present. */
function reactionFromTags(tags: unknown): string | null {
  if (!Array.isArray(tags)) return null;
  for (const entry of tags) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const tag = entry as Record<string, unknown>;
    if (tag.type === 'Emoji' && typeof tag.name === 'string') return tag.name;
  }
  return null;
}

export interface LikeReaction {
  emoji: string;
  /** False when the peer sent no reaction at all (an ordinary Mastodon Like). */
  explicit: boolean;
}

/**
 * Read the reaction of an inbound Like (or of the embedded Like in an Undo).
 *
 * `_misskey_reaction` wins over `content`, which in turn wins over an Emoji
 * tag name. Any candidate that fails validation is skipped instead of being
 * stored verbatim.
 */
export function readLikeReaction(activity: Record<string, unknown>): LikeReaction {
  for (const value of [activity._misskey_reaction, activity.content, reactionFromTags(activity.tag)]) {
    const emoji = normalizeReactionEmoji(value);
    if (emoji) return { emoji, explicit: true };
  }
  return { emoji: REMOTE_LIKE_EMOJI, explicit: false };
}

/** Minimal D1 surface used here, so this helper stays runtime-neutral. */
interface ReactionDb {
  prepare(query: string): {
    bind(...values: unknown[]): { run(): Promise<unknown> };
  };
}

/** Keep a single reaction row for a remote actor, replacing a changed emoji. */
export async function syncRemoteReaction(
  db: ReactionDb,
  postId: string,
  actorId: string,
  emoji: string,
): Promise<void> {
  await db.prepare('DELETE FROM reactions WHERE post_id = ? AND user_id = ?').bind(postId, actorId).run();
  await db
    .prepare('INSERT OR IGNORE INTO reactions (post_id, user_id, emoji) VALUES (?, ?, ?)')
    .bind(postId, actorId, emoji)
    .run();
}

/**
 * Retract a remote actor's reaction. A bare Undo names no reaction: deleting
 * every row owned by that actor is the safe fallback and cannot touch a local
 * user's reaction with the same emoji.
 */
export async function removeRemoteReaction(
  db: ReactionDb,
  postId: string,
  actorId: string,
  emoji: string | null,
): Promise<void> {
  const statement = emoji
    ? db.prepare('DELETE FROM reactions WHERE post_id = ? AND user_id = ? AND emoji = ?').bind(postId, actorId, emoji)
    : db.prepare('DELETE FROM reactions WHERE post_id = ? AND user_id = ?').bind(postId, actorId);
  await statement.run();
}
