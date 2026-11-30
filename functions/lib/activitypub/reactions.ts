/**
 * Reaction helpers for outbound ActivityPub delivery.
 *
 * The default heart is used when a local reaction has no emoji of its own.
 * Inbound Likes only move engagement counters; they never create reaction rows.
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
