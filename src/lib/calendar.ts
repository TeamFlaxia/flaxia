// Pure, DOM-free date/time helpers for the calendar picker and scheduled
// posts. Local inputs use the browser-local `YYYY-MM-DDTHH:mm` format that
// `<input type="datetime-local">` and `<input type="time">` understand.

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const POLL_DEFAULT_DURATION_MS = DAY_MS;
export const MAX_POLL_DURATION_MS = 365 * DAY_MS;

export interface CalendarDay {
  /** Local calendar date as `YYYY-MM-DD`. */
  date: string;
  /** Day of month, 1-31. */
  day: number;
  /** False for the trailing days of the previous/next month in the grid. */
  inMonth: boolean;
}

export interface DurationPreset {
  key: 'in_1h' | 'in_1d' | 'in_3d' | 'in_7d';
  ms: number;
}

export const DATE_TIME_PRESETS: readonly DurationPreset[] = [
  { key: 'in_1h', ms: HOUR_MS },
  { key: 'in_1d', ms: DAY_MS },
  { key: 'in_3d', ms: 3 * DAY_MS },
  { key: 'in_7d', ms: 7 * DAY_MS },
];

export type DateTimeIssue = 'invalid' | 'past' | 'too_far';

const LOCAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatLocalDateInput(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatLocalDateTimeInput(date: Date): string {
  return `${formatLocalDateInput(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Parse a local `YYYY-MM-DDTHH:mm` value into an ISO instant. */
export function localInputToIso(value: string): string | null {
  const match = LOCAL_DATE_TIME_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  return date.toISOString();
}

/**
 * Accept either a local `YYYY-MM-DDTHH:mm` value or any ISO instant and return
 * an ISO string. Invalid values return null.
 */
export function parseDateTimeToIso(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (LOCAL_DATE_TIME_RE.test(trimmed)) return localInputToIso(trimmed);
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Convert an ISO instant into the local `YYYY-MM-DDTHH:mm` input value. */
export function isoToLocalInput(value: string | null | undefined): string {
  const iso = parseDateTimeToIso(value);
  if (!iso) return '';
  return formatLocalDateTimeInput(new Date(iso));
}

/** Local date (`YYYY-MM-DD`) of an ISO instant, or '' when invalid. */
export function isoToLocalDate(value: string | null | undefined): string {
  const iso = parseDateTimeToIso(value);
  if (!iso) return '';
  return formatLocalDateInput(new Date(iso));
}

export function parseLocalDate(value: string): { year: number; month: number; day: number } | null {
  const match = LOCAL_DATE_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return { year, month, day };
}

/** Combine a local date (`YYYY-MM-DD`) and `HH:mm` time into an ISO instant. */
export function localDateAndTimeToIso(dateValue: string, timeValue: string): string | null {
  const date = parseLocalDate(dateValue);
  if (!date) return null;
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeValue.trim());
  if (!timeMatch) return null;
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (hour > 23 || minute > 59) return null;
  return localInputToIso(`${dateValue.trim()}T${pad2(hour)}:${pad2(minute)}`);
}

/**
 * Sunday-start 6-week month grid (42 cells) including adjacent-month days.
 * `month` is 0-based, matching `Date#getMonth()`.
 */
export function monthGrid(year: number, month: number): CalendarDay[] {
  const first = new Date(year, month, 1);
  const startOffset = -first.getDay();
  const days: CalendarDay[] = [];
  for (let i = 0; i < 42; i++) {
    const date = new Date(year, month, 1 + startOffset + i);
    days.push({
      date: formatLocalDateInput(date),
      day: date.getDate(),
      inMonth: date.getMonth() === month && date.getFullYear() === year,
    });
  }
  return days;
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const total = year * 12 + month + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12;
  return { year: nextYear, month: nextMonth };
}

/** Month navigation for the picker's view state. */
export function stepCalendarMonth(
  view: { year: number; month: number },
  delta: number,
): { year: number; month: number } {
  return shiftMonth(view.year, view.month, delta);
}

export function monthLabel(year: number, month: number, locale = 'ja'): string {
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }).format(new Date(year, month, 1));
}

export function dayLabel(year: number, month: number, day: number, locale = 'ja'): string {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  }).format(new Date(year, month, day));
}

/** Sunday-first weekday headers, e.g. 日/月/火... for ja. */
export function weekdayLabels(locale = 'ja'): string[] {
  const formatter = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  // 2024-01-07 is a Sunday, so this walks Sunday → Saturday.
  return Array.from({ length: 7 }, (_, i) => formatter.format(new Date(2024, 0, 7 + i)));
}

export function formatDateTimeLabel(value: string | null | undefined, locale = 'ja'): string {
  const iso = parseDateTimeToIso(value);
  if (!iso) return '';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

export function formatDateLabel(value: string, locale = 'ja'): string {
  const parsed = parseLocalDate(value);
  if (!parsed) return '';
  return dayLabel(parsed.year, parsed.month - 1, parsed.day, locale);
}

/** ISO instant `deltaMs` after `now`. */
export function presetIsoFromNow(deltaMs: number, now: number = Date.now()): string {
  return new Date(now + deltaMs).toISOString();
}

export function toInstantMs(value: string | null | undefined): number | null {
  const iso = parseDateTimeToIso(value);
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function validateFutureDateTime(
  value: string | null | undefined,
  options: { now?: number; maxDurationMs?: number } = {},
): DateTimeIssue | null {
  const ms = toInstantMs(value);
  if (ms === null) return 'invalid';
  const now = options.now ?? Date.now();
  if (ms <= now) return 'past';
  if (options.maxDurationMs !== undefined && ms - now > options.maxDurationMs) return 'too_far';
  return null;
}

/** True when `value` is a valid instant that is not earlier than `min`. */
export function isAtOrAfterMin(value: string | null | undefined, min: string | null | undefined): boolean {
  const ms = toInstantMs(value);
  if (ms === null) return false;
  const minMs = toInstantMs(min);
  if (minMs === null) return true;
  return ms >= minMs;
}

/** True when a local calendar date (`YYYY-MM-DD`) is before the min instant's local day. */
export function isLocalDayBeforeMin(dateValue: string, min: string | null | undefined): boolean {
  const parsed = parseLocalDate(dateValue);
  if (!parsed) return true;
  const minMs = toInstantMs(min);
  if (minMs === null) return false;
  const minDate = new Date(minMs);
  const minDayStart = new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate());
  const candidateStart = new Date(parsed.year, parsed.month - 1, parsed.day);
  return candidateStart.getTime() < minDayStart.getTime();
}
