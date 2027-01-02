/**
 * Server-side custom stamp ownership checks.
 *
 * Stamps are stored as `:name:` in `custom_stamps`, unique per user. The client
 * only renders `:name:` tokens owned by the author and only offers own stamps
 * in the picker, but a hacked client can call the API directly. These helpers
 * enforce the same rules on text writes, reactions, and feed enrichment.
 */
import { normalizeReactionEmoji } from './activitypub/reactions.ts';
import type { Db } from './ports/index.ts';

export const CUSTOM_STAMP_MAX_LENGTH = 32;
export const CUSTOM_STAMP_OWNERSHIP_ERROR = 'Custom stamps must be owned by the author';

export function extractCustomStampTokens(text: string): string[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const pattern = /:([A-Za-z0-9_-]+):/g;
  const tokens = new Set<string>();
  for (const match of text.matchAll(pattern)) tokens.add(match[0]);
  return [...tokens];
}

/**
 * Return the `:name:` tokens that match only custom stamps owned by other
 * users. Tokens with no `custom_stamps` row stay plain text (and unknown
 * shortcodes keep their federation compatibility).
 */
export async function foreignCustomStampTokens(db: Db, userId: string, text: string): Promise<string[]> {
  const tokens = extractCustomStampTokens(text);
  if (tokens.length === 0) return [];
  const placeholders = tokens.map(() => '?').join(',');
  const result = await db
    .prepare(`SELECT name, user_id FROM custom_stamps WHERE name IN (${placeholders})`)
    .bind(...tokens)
    .all<{ name: string; user_id: string }>();
  const owners = new Map<string, Set<string>>();
  for (const row of result.results || []) {
    let set = owners.get(row.name);
    if (!set) {
      set = new Set();
      owners.set(row.name, set);
    }
    set.add(row.user_id);
  }
  return tokens.filter((token) => {
    const set = owners.get(token);
    return Boolean(set && !set.has(userId));
  });
}

/** Return a user-facing error message when any stamp token is foreign, else null. */
export async function customStampOwnershipError(db: Db, userId: string, text: string): Promise<string | null> {
  const foreign = await foreignCustomStampTokens(db, userId, text);
  return foreign.length > 0 ? CUSTOM_STAMP_OWNERSHIP_ERROR : null;
}

/** True when the given stamp token exists in `custom_stamps` and belongs to `userId`. */
export async function customStampOwnedBy(db: Db, userId: string, token: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 FROM custom_stamps WHERE name = ? AND user_id = ?')
    .bind(token, userId)
    .first();
  return Boolean(row);
}

/** Broad shape check for a colon-wrapped custom emoji / shortcode token. */
export function isColonToken(emoji: string): boolean {
  return /^:.+:$/.test(emoji);
}

export type ReactionEmojiError = { status: 400 | 403; error: string };

/**
 * Validate a reaction emoji after trimming.
 *
 * - colon-wrapped tokens matching a `custom_stamps` row must be owned by the
 *   reacting user (403 otherwise);
 * - unknown colon shortcodes stay accepted when they look like Misskey
 *   shortcodes (`:blobcat:`) for federation compatibility;
 * - non-colon values must normalize to a Unicode emoji, so arbitrary text is
 *   rejected with 400.
 */
export async function reactionEmojiError(db: Db, userId: string, emoji: string): Promise<ReactionEmojiError | null> {
  if (emoji.length === 0) return { status: 400, error: 'Invalid emoji' };
  if (emoji.length > CUSTOM_STAMP_MAX_LENGTH) return { status: 400, error: 'Emoji too long' };
  const normalized = normalizeReactionEmoji(emoji);
  if (isColonToken(emoji)) {
    const rows = await db
      .prepare('SELECT user_id FROM custom_stamps WHERE name = ?')
      .bind(emoji)
      .all<{ user_id: string }>();
    const results = rows.results || [];
    if (results.length > 0) {
      if (results.some((row) => row.user_id === userId)) return null;
      return { status: 403, error: 'Custom stamp is not yours' };
    }
  }
  return normalized ? null : { status: 400, error: 'Invalid emoji' };
}
