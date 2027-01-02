/**
 * Poll result-visibility helpers shared by every server read path that returns
 * poll options. Results (votes_count) are only public once the viewer has voted
 * or the poll has expired; non-voters see options without counts.
 */

/** True when a poll's end timestamp is present and has passed. */
export function isPollExpired(endsAt: string | null | undefined, nowMs: number = Date.now()): boolean {
  if (!endsAt) return false;
  const ms = Date.parse(endsAt);
  return Number.isFinite(ms) && ms <= nowMs;
}

/** A viewer may see vote counts after voting or once the poll has ended. */
export function canSeePollResults(hasVoted: boolean, expired: boolean): boolean {
  return hasVoted || expired;
}

/**
 * Strip `votes_count` from option rows unless counts are visible to this
 * viewer. Returns fresh objects so cached/shared rows are never mutated.
 */
export function filterPollOptionCounts<T extends { votes_count?: unknown }>(
  options: T[],
  showCounts: boolean,
): Array<Omit<T, 'votes_count'> | T> {
  if (showCounts) return options;
  return options.map((option) => {
    const { votes_count: _votesCount, ...rest } = option;
    return rest;
  });
}

/** Shape a poll row plus its options for a post-detail response, hiding
 * vote counts until the viewer has voted or the poll expired. */
export function pollForViewer(
  poll: Record<string, unknown>,
  options: unknown[],
  userVote: string | null,
): Record<string, unknown> {
  const endsAt = (poll.ends_at as string | undefined) ?? null;
  const expired = isPollExpired(endsAt);
  return {
    id: poll.id as string,
    question: poll.question as string,
    multipleChoice: !!poll.multiple_choice,
    endsAt,
    imageKey: (poll.image_key as string | null) ?? null,
    options: filterPollOptionCounts(
      options as Array<Record<string, unknown>>,
      canSeePollResults(Boolean(userVote), expired),
    ),
    userVote,
    expired,
  };
}

import type { Db } from './ports/index.ts';

/** Minimal blob-store surface needed to clean up poll images. */
interface PollImageBucket {
  delete(key: string): Promise<unknown>;
}

/** Delete R2 objects for poll images referenced by the given posts. */
export async function deletePollImageObjects(db: Db, bucket: PollImageBucket, postIds: string[]): Promise<void> {
  if (postIds.length === 0) return;
  const placeholders = postIds.map(() => '?').join(',');
  const rows = await db
    .prepare(`SELECT image_key FROM polls WHERE post_id IN (${placeholders}) AND image_key IS NOT NULL`)
    .bind(...postIds)
    .all<{ image_key: string }>();
  for (const row of rows.results || []) {
    await bucket.delete(row.image_key).catch(() => {});
  }
}
