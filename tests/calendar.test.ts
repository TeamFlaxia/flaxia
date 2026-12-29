import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DATE_TIME_PRESETS,
  DAY_MS,
  formatDateLabel,
  formatDateTimeLabel,
  formatLocalDateTimeInput,
  HOUR_MS,
  isAtOrAfterMin,
  isLocalDayBeforeMin,
  isoToLocalInput,
  localDateAndTimeToIso,
  localInputToIso,
  monthGrid,
  monthLabel,
  parseDateTimeToIso,
  presetIsoFromNow,
  shiftMonth,
  stepCalendarMonth,
  validateFutureDateTime,
  weekdayLabels,
} from '../src/lib/calendar.ts';

describe('calendar helpers', () => {
  describe('local datetime parsing', () => {
    it('round-trips local YYYY-MM-DDTHH:mm values through ISO', () => {
      const iso = localInputToIso('2026-12-29T09:30');
      assert.ok(iso);
      const date = new Date(iso as string);
      assert.equal(date.getFullYear(), 2026);
      assert.equal(date.getMonth(), 11);
      assert.equal(date.getDate(), 29);
      assert.equal(date.getHours(), 9);
      assert.equal(date.getMinutes(), 30);
      assert.equal(isoToLocalInput(iso), '2026-12-29T09:30');
    });

    it('rejects rolled-over and malformed local values', () => {
      assert.equal(localInputToIso('2026-02-31T10:00'), null);
      assert.equal(localInputToIso('2026-13-01T10:00'), null);
      assert.equal(localInputToIso('2026-01-01T25:00'), null);
      assert.equal(localInputToIso('not-a-date'), null);
      assert.equal(localInputToIso(''), null);
    });

    it('parses both ISO instants and local values', () => {
      assert.equal(parseDateTimeToIso('2026-12-29T09:30Z'), '2026-12-29T09:30:00.000Z');
      assert.equal(parseDateTimeToIso('nope'), null);
      const local = localInputToIso('2026-06-15T18:00');
      assert.equal(parseDateTimeToIso('2026-06-15T18:00'), local);
    });

    it('combines a local date and time input', () => {
      assert.equal(localDateAndTimeToIso('2026-06-15', '18:05'), localInputToIso('2026-06-15T18:05'));
      assert.equal(localDateAndTimeToIso('2026-02-30', '18:05'), null);
      assert.equal(localDateAndTimeToIso('2026-06-15', '24:00'), null);
    });
  });

  describe('month grid', () => {
    it('builds a Sunday-start 6-week grid with adjacent-month days', () => {
      const days = monthGrid(2026, 0); // January 2026 starts on Thursday
      assert.equal(days.length, 42);
      assert.equal(days[0].date, '2025-12-28');
      assert.equal(days[0].inMonth, false);
      assert.equal(days[4].date, '2026-01-01');
      assert.equal(days[4].inMonth, true);
      assert.equal(days.filter((day) => day.inMonth).length, 31);
      assert.equal(days[41].date, '2026-02-07');
      assert.equal(days[41].inMonth, false);
    });

    it('starts on the 1st when the month starts on Sunday', () => {
      const days = monthGrid(2026, 1); // February 2026 starts on Sunday
      assert.equal(days[0].date, '2026-02-01');
      assert.equal(days[0].inMonth, true);
      assert.equal(days[27].date, '2026-02-28');
      assert.equal(days[27].inMonth, true);
    });

    it('navigates months across year boundaries', () => {
      assert.deepEqual(shiftMonth(2026, 0, -1), { year: 2025, month: 11 });
      assert.deepEqual(shiftMonth(2026, 11, 1), { year: 2027, month: 0 });
      assert.deepEqual(stepCalendarMonth({ year: 2026, month: 5 }, 12), { year: 2027, month: 5 });
    });
  });

  describe('labels', () => {
    it('renders Japanese weekday headers from Sunday', () => {
      assert.deepEqual(weekdayLabels('ja'), ['日', '月', '火', '水', '木', '金', '土']);
    });

    it('renders English weekday headers from Sunday', () => {
      assert.deepEqual(weekdayLabels('en-US'), ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    });

    it('formats month and day labels for both locales', () => {
      assert.match(monthLabel(2026, 0, 'en-US'), /January 2026/);
      assert.match(monthLabel(2026, 0, 'ja'), /2026年1月/);
      const jaDay = formatDateLabel('2026-12-29', 'ja');
      assert.match(jaDay, /2026/);
      assert.match(jaDay, /12/);
      assert.match(jaDay, /29/);
      const label = formatDateTimeLabel('2026-12-29T15:45', 'ja');
      assert.match(label, /2026/);
      assert.match(label, /15:45/);
    });
  });

  describe('presets and validation', () => {
    const NOW = Date.parse('2026-12-29T00:00:00.000Z');

    it('exposes quick duration presets including 1h, 1d, 3d and 7d', () => {
      assert.deepEqual(
        DATE_TIME_PRESETS.map((preset) => preset.ms),
        [HOUR_MS, DAY_MS, 3 * DAY_MS, 7 * DAY_MS],
      );
      assert.equal(presetIsoFromNow(HOUR_MS, NOW), new Date(NOW + HOUR_MS).toISOString());
    });

    it('validates future instants, past instants and the maximum window', () => {
      assert.equal(validateFutureDateTime(new Date(NOW + 1000).toISOString(), { now: NOW }), null);
      assert.equal(validateFutureDateTime(new Date(NOW).toISOString(), { now: NOW }), 'past');
      assert.equal(validateFutureDateTime('garbage', { now: NOW }), 'invalid');
      assert.equal(
        validateFutureDateTime(new Date(NOW + 2 * DAY_MS).toISOString(), { now: NOW, maxDurationMs: DAY_MS }),
        'too_far',
      );
      assert.equal(validateFutureDateTime(formatLocalDateTimeInput(new Date(NOW + HOUR_MS)), { now: NOW }), null);
    });

    it('checks minimums against daily boundaries', () => {
      const minIso = localInputToIso('2026-12-30T10:00');
      assert.ok(minIso);
      assert.equal(isAtOrAfterMin(localInputToIso('2026-12-30T10:00'), minIso), true);
      assert.equal(isAtOrAfterMin(localInputToIso('2026-12-30T09:59'), minIso), false);
      assert.equal(isLocalDayBeforeMin('2026-12-29', minIso), true);
      assert.equal(isLocalDayBeforeMin('2026-12-30', minIso), false);
    });
  });
});
