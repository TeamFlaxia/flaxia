import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DAY_MS, formatLocalDateTimeInput, localInputToIso, MAX_POLL_DURATION_MS } from '../src/lib/calendar.ts';
import {
  buildPollData,
  canSubmit,
  charMeter,
  fileExtension,
  isGameFile,
  MAX_MEDIA_FILE_BYTES,
  parseComposerAutosave,
  parseComposerDrafts,
  validatePollEndsAt,
  validateScheduledAt,
  validateSubmission,
} from '../src/lib/composer/logic.ts';

describe('composer logic (shared with the Svelte rewrite)', () => {
  describe('parseComposerDrafts', () => {
    it('returns an empty list for anything that is not an array', () => {
      assert.deepEqual(parseComposerDrafts(null), []);
      assert.deepEqual(parseComposerDrafts({}), []);
      assert.deepEqual(parseComposerDrafts('nope'), []);
    });

    it('keeps only well-formed drafts', () => {
      const drafts = parseComposerDrafts([
        { id: 'a', text: 'hello', savedAt: 1 },
        { id: 'b', text: 'bad timestamp', savedAt: Number.NaN },
        { id: 3, text: 'bad id', savedAt: 1 },
        null,
        'junk',
      ]);
      assert.deepEqual(drafts, [{ id: 'a', text: 'hello', savedAt: 1 }]);
    });
  });

  describe('parseComposerAutosave', () => {
    it('rejects malformed values', () => {
      assert.equal(parseComposerAutosave(null), null);
      assert.equal(parseComposerAutosave({ text: 1, savedAt: 2 }), null);
      assert.equal(parseComposerAutosave({ text: 'x', savedAt: Number.POSITIVE_INFINITY }), null);
      assert.equal(
        parseComposerAutosave({ text: 'x', savedAt: 1, poll: { question: 'q', options: 'no', duration: '1d' } }),
        null,
      );
    });

    it('accepts a plain autosave and one with a valid poll', () => {
      assert.deepEqual(parseComposerAutosave({ text: 'x', savedAt: 1 }), { text: 'x', savedAt: 1 });
      const withPoll = {
        text: 'x',
        savedAt: 1,
        poll: { question: 'q', options: ['a', 'b'], duration: '86400000' },
      };
      assert.deepEqual(parseComposerAutosave(withPoll), withPoll);
    });

    it('accepts poll endsAt and scheduledAt extensions but rejects bad types', () => {
      const extended = {
        text: 'x',
        savedAt: 1,
        scheduledAt: '2026-12-30T09:00:00.000Z',
        poll: { question: 'q', options: ['a', 'b'], duration: '86400000', endsAt: '2026-12-31T09:00:00.000Z' },
      };
      assert.deepEqual(parseComposerAutosave(extended), extended);
      assert.equal(parseComposerAutosave({ text: 'x', savedAt: 1, scheduledAt: 42 }), null);
      assert.equal(
        parseComposerAutosave({
          text: 'x',
          savedAt: 1,
          poll: { question: 'q', options: ['a', 'b'], duration: '86400000', endsAt: 42 },
        }),
        null,
      );
    });
  });

  describe('file helpers', () => {
    it('normalises extensions to lowercase', () => {
      assert.equal(fileExtension('PHOTO.PNG'), 'png');
      assert.equal(fileExtension('noext'), 'noext');
    });

    it('recognises executable game files', () => {
      assert.equal(isGameFile('level.ZIP'), true);
      assert.equal(isGameFile('game.swf'), true);
      assert.equal(isGameFile('picture.png'), false);
    });
  });

  describe('charMeter', () => {
    it('tracks the conic-gradient ratio and meter states', () => {
      assert.deepEqual(charMeter(0), { ratio: 0, state: 'idle', empty: true });
      assert.equal(charMeter(181).state, 'warn');
      assert.equal(charMeter(199).state, 'warn');
      assert.deepEqual(charMeter(200), { ratio: 1, state: 'max', empty: false });
      assert.equal(charMeter(250).ratio, 1, 'ratio is clamped at 1');
      assert.equal(charMeter(-5).ratio, 0, 'ratio is clamped at 0');
    });
  });

  describe('canSubmit', () => {
    it('requires text or a quoted post and rejects while submitting', () => {
      assert.equal(canSubmit('', null, false), false);
      assert.equal(canSubmit('   ', null, false), false);
      assert.equal(canSubmit('   ', { id: 'q' }, false), true);
      assert.equal(canSubmit('hello', null, false), true);
      assert.equal(canSubmit('hello', null, true), false);
    });
  });

  describe('buildPollData', () => {
    it('returns null when the poll is off or incomplete', () => {
      assert.equal(buildPollData({ active: false, question: 'q', options: ['a', 'b'], durationMs: 1 }), null);
      assert.equal(buildPollData({ active: true, question: '', options: ['a', 'b'], durationMs: 1 }), null);
      assert.equal(buildPollData({ active: true, question: 'q', options: ['a', ''], durationMs: 1 }), null);
    });

    it('trims fields and computes endsAt from the duration', () => {
      const poll = buildPollData({
        active: true,
        question: '  Best?  ',
        options: [' a ', '  ', ' b '],
        durationMs: 1000,
        now: 0,
      });
      assert.deepEqual(poll, {
        question: 'Best?',
        options: ['a', 'b'],
        multipleChoice: false,
        endsAt: new Date(1000).toISOString(),
      });
    });

    it('uses an explicit local or ISO endsAt when provided', () => {
      const now = Date.parse('2026-12-29T00:00:00.000Z');
      const targetMs = now + 2 * DAY_MS;
      const local = formatLocalDateTimeInput(new Date(targetMs));
      const poll = buildPollData({
        active: true,
        question: 'When?',
        options: ['a', 'b'],
        durationMs: 1000,
        endsAt: local,
        now,
      });
      assert.equal(poll?.endsAt, localInputToIso(local));
      const isoPoll = buildPollData({
        active: true,
        question: 'When?',
        options: ['a', 'b'],
        endsAt: new Date(targetMs).toISOString(),
        now,
      });
      assert.equal(isoPoll?.endsAt, new Date(targetMs).toISOString());
    });

    it('rejects past, invalid, and more-than-a-year poll end times', () => {
      const now = Date.parse('2026-12-29T00:00:00.000Z');
      const base = { active: true, question: 'q', options: ['a', 'b'], now };
      assert.equal(buildPollData({ ...base, endsAt: new Date(now - 1000).toISOString() }), null);
      assert.equal(buildPollData({ ...base, endsAt: 'not-a-date' }), null);
      assert.equal(buildPollData({ ...base, endsAt: new Date(now + MAX_POLL_DURATION_MS + 1000).toISOString() }), null);
      assert.deepEqual(validatePollEndsAt('not-a-date', now), { key: 'poll.error_ends_invalid' });
      assert.deepEqual(validatePollEndsAt(new Date(now).toISOString(), now), { key: 'poll.error_ends_past' });
      assert.deepEqual(validatePollEndsAt(new Date(now + MAX_POLL_DURATION_MS + 1000).toISOString(), now), {
        key: 'poll.error_ends_too_far',
      });
      assert.equal(validatePollEndsAt(new Date(now + DAY_MS).toISOString(), now), null);
    });
  });

  describe('validateScheduledAt', () => {
    const now = Date.parse('2026-12-29T00:00:00.000Z');

    it('treats empty values as immediate publishing', () => {
      assert.equal(validateScheduledAt(null, now), null);
      assert.equal(validateScheduledAt(undefined, now), null);
      assert.equal(validateScheduledAt('   ', now), null);
    });

    it('accepts future instants and rejects past or invalid ones', () => {
      assert.equal(validateScheduledAt(new Date(now + DAY_MS).toISOString(), now), null);
      assert.deepEqual(validateScheduledAt(new Date(now - 1).toISOString(), now), {
        key: 'composer.error_schedule_past',
      });
      assert.deepEqual(validateScheduledAt('garbage', now), { key: 'composer.error_schedule_invalid' });
    });
  });

  describe('validateSubmission', () => {
    const within = { size: 1024 };
    const tooBig = { size: MAX_MEDIA_FILE_BYTES + 1 };

    it('passes a normal submission', () => {
      assert.equal(
        validateSubmission({ selectedFile: null, selectedMedia: [within, within], maxMediaAttachments: 4 }),
        null,
      );
    });

    it('rejects an oversized primary file first', () => {
      assert.deepEqual(validateSubmission({ selectedFile: tooBig, selectedMedia: [], maxMediaAttachments: 4 }), {
        key: 'composer.error_file_too_large',
      });
    });

    it('enforces the plan-dependent media count', () => {
      assert.deepEqual(
        validateSubmission({ selectedFile: null, selectedMedia: [within, within, within], maxMediaAttachments: 2 }),
        { key: 'composer.error_too_many_media', max: 2 },
      );
    });

    it('rejects an oversized media item', () => {
      assert.deepEqual(
        validateSubmission({ selectedFile: null, selectedMedia: [within, tooBig], maxMediaAttachments: 4 }),
        { key: 'composer.error_file_too_large' },
      );
    });

    it('rejects a total over the cap', () => {
      const large = { size: MAX_MEDIA_FILE_BYTES - 1 };
      assert.deepEqual(
        validateSubmission({ selectedFile: null, selectedMedia: [large, large, large], maxMediaAttachments: 10 }),
        { key: 'composer.error_total_too_large', max: 50 },
      );
    });

    it('counts a poll image against the attachment limit and per-file cap', () => {
      assert.equal(
        validateSubmission({
          selectedFile: null,
          selectedMedia: [within, within],
          pollImage: within,
          maxMediaAttachments: 3,
        }),
        null,
      );
      assert.deepEqual(
        validateSubmission({
          selectedFile: null,
          selectedMedia: [within, within],
          pollImage: within,
          maxMediaAttachments: 2,
        }),
        { key: 'composer.error_too_many_media', max: 2 },
      );
      assert.deepEqual(
        validateSubmission({ selectedFile: null, selectedMedia: [], pollImage: tooBig, maxMediaAttachments: 4 }),
        { key: 'composer.error_file_too_large' },
      );
    });

    it('counts a poll image toward the total attachment size', () => {
      const large = { size: MAX_MEDIA_FILE_BYTES - 1 };
      assert.deepEqual(
        validateSubmission({
          selectedFile: null,
          selectedMedia: [large, large],
          pollImage: large,
          maxMediaAttachments: 10,
        }),
        { key: 'composer.error_total_too_large', max: 50 },
      );
    });
  });
});
