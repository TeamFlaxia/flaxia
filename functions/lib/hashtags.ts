/**
 * Shared hashtag extraction for post and reply writes. The server derives the
 * stored hashtag set from the text itself and enforces the same cap the client
 * shows in the composer.
 */

export const MAX_HASHTAGS = 5;

const HASHTAG_RE = /#([a-zA-Z0-9_\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+)/gu;

/** Extract the de-duplicated hashtag set from post/reply text, in order. */
export function extractHashtags(text: string): string[] {
  const tags = new Set<string>();
  for (const match of text.matchAll(HASHTAG_RE)) {
    tags.add(match[1]);
  }
  return Array.from(tags);
}
