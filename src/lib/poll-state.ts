export interface PollExpiryState {
  endsAt?: string | null;
  expired?: boolean;
}

/** Return whether the server or the end timestamp says a poll has ended. */
export function isPollExpired(poll: PollExpiryState, now = Date.now()): boolean {
  if (poll.expired === true) return true;
  if (!poll.endsAt) return false;

  const endTime = Date.parse(poll.endsAt);
  return Number.isFinite(endTime) && endTime <= now;
}

/** Results are available to everyone once a poll ends, and to voters while it is open. */
export function shouldShowPollResults(poll: PollExpiryState, hasVoted: boolean, now = Date.now()): boolean {
  return hasVoted || isPollExpired(poll, now);
}

export interface PollOptionCounts {
  votes_count?: number | null;
}

/** True when the response actually includes vote counts for every option. */
export function pollHasVoteCounts(options: readonly PollOptionCounts[]): boolean {
  return options.length > 0 && options.every((option) => typeof option.votes_count === 'number');
}

/**
 * Whether totals/percentages can be rendered. The server omits `votes_count`
 * for non-voters until the poll ends, so showing totals requires both result
 * visibility and actual counts (otherwise the UI would report "0 votes").
 */
export function shouldShowPollTotals(
  poll: PollExpiryState,
  options: readonly PollOptionCounts[],
  hasVoted: boolean,
  now = Date.now(),
): boolean {
  return shouldShowPollResults(poll, hasVoted, now) && pollHasVoteCounts(options);
}
