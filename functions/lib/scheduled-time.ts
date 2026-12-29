/**
 * Pure validation helpers for scheduled post publication times.
 *
 * Kept free of platform dependencies so the composer route and unit tests can
 * share the exact same rules.
 */

/** Maximum distance into the future a post may be scheduled. */
export const MAX_SCHEDULE_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export interface NormalizedScheduledAt {
  /** Normalized ISO instant when a value was supplied and valid. */
  scheduledAt: string | null;
  /** Validation message when a supplied value was rejected. */
  error: string | null;
}

/**
 * Validate an optional `scheduledAt` input.
 *
 * `undefined`/`null` mean "not scheduled" and succeed with `scheduledAt: null`.
 * Any other value must be a strict ISO 8601 datetime string with an explicit
 * timezone, strictly in the future and no more than one year ahead.
 */
export function normalizeScheduledAt(value: unknown, nowMs: number = Date.now()): NormalizedScheduledAt {
  if (value === undefined || value === null) return { scheduledAt: null, error: null };
  if (typeof value !== 'string') {
    return { scheduledAt: null, error: 'scheduledAt must be an ISO 8601 datetime string' };
  }
  const match = ISO_DATETIME_RE.exec(value);
  if (!match) {
    return { scheduledAt: null, error: 'scheduledAt must be an ISO 8601 datetime with timezone' };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const offsetHour = match[10] === undefined ? 0 : Number(match[10]);
  const offsetMinute = match[11] === undefined ? 0 : Number(match[11]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  ) {
    return { scheduledAt: null, error: 'scheduledAt is not a valid calendar datetime' };
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    return { scheduledAt: null, error: 'scheduledAt must be a valid datetime' };
  }
  if (ms <= nowMs) {
    return { scheduledAt: null, error: 'scheduledAt must be in the future' };
  }
  if (ms > nowMs + MAX_SCHEDULE_AHEAD_MS) {
    return { scheduledAt: null, error: 'scheduledAt must be within one year' };
  }
  return { scheduledAt: new Date(ms).toISOString(), error: null };
}
