// Pure, DOM-free composer logic shared by the legacy DOM controller and the
// Svelte composer. Keeping these rules here lets the Svelte rewrite reuse the
// exact same behaviour instead of re-deriving it from the old component.

import { GAME_FILE_EXTENSIONS } from '../../../shared/file-extensions.ts';
import {
  MAX_POLL_DURATION_MS,
  POLL_DEFAULT_DURATION_MS,
  parseDateTimeToIso,
  validateFutureDateTime,
} from '../calendar.ts';

export const POST_CHAR_LIMIT = 200;
export const CHAR_WARN_THRESHOLD = 180;
export const MAX_MEDIA_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_MEDIA_TOTAL_BYTES = 50 * 1024 * 1024;

export interface ComposerDraft {
  id: string;
  text: string;
  savedAt: number;
}

export interface ComposerAutosavePoll {
  question: string;
  options: string[];
  duration: string;
  /** Explicit poll end instant (ISO). Older autosaves only carry `duration`. */
  endsAt?: string;
}

export interface ComposerAutosave {
  text: string;
  savedAt: number;
  poll?: ComposerAutosavePoll;
  /** Scheduled publish instant (ISO), when the composer has one selected. */
  scheduledAt?: string;
}

export interface PollData {
  question: string;
  options: string[];
  multipleChoice: boolean;
  endsAt?: string;
  imageKey?: string | null;
}

export type MeterState = 'idle' | 'warn' | 'max';

export function parseComposerDrafts(value: unknown): ComposerDraft[] {
  if (!Array.isArray(value)) return [];
  return value.filter((draft): draft is ComposerDraft => {
    if (typeof draft !== 'object' || draft === null) return false;
    const candidate = draft as Record<string, unknown>;
    return (
      typeof candidate.id === 'string' &&
      typeof candidate.text === 'string' &&
      typeof candidate.savedAt === 'number' &&
      Number.isFinite(candidate.savedAt)
    );
  });
}

export function parseComposerAutosave(value: unknown): ComposerAutosave | null {
  if (typeof value !== 'object' || value === null) return null;
  const draft = value as Partial<ComposerAutosave>;
  if (typeof draft.text !== 'string' || typeof draft.savedAt !== 'number' || !Number.isFinite(draft.savedAt))
    return null;
  if (draft.scheduledAt !== undefined && typeof draft.scheduledAt !== 'string') return null;
  if (
    draft.poll &&
    (typeof draft.poll.question !== 'string' ||
      !Array.isArray(draft.poll.options) ||
      !draft.poll.options.every((option) => typeof option === 'string') ||
      typeof draft.poll.duration !== 'string' ||
      (draft.poll.endsAt !== undefined && typeof draft.poll.endsAt !== 'string'))
  )
    return null;
  return draft as ComposerAutosave;
}

export function fileExtension(name: string): string {
  return name.toLowerCase().split('.').pop() || '';
}

export function isGameFile(name: string): boolean {
  return GAME_FILE_EXTENSIONS.has(fileExtension(name));
}

/** Mirror of the legacy conic-gradient progress ring + meter state machine. */
export function charMeter(length: number): { ratio: number; state: MeterState; empty: boolean } {
  return {
    ratio: Math.max(0, Math.min(1, length / POST_CHAR_LIMIT)),
    state: length >= POST_CHAR_LIMIT ? 'max' : length > CHAR_WARN_THRESHOLD ? 'warn' : 'idle',
    empty: length === 0,
  };
}

export function canSubmit(text: string, quoted: unknown, isSubmitting: boolean): boolean {
  return (text.trim().length > 0 || quoted != null) && !isSubmitting;
}

export type PollEndIssue =
  | { key: 'poll.error_ends_invalid' }
  | { key: 'poll.error_ends_past' }
  | { key: 'poll.error_ends_too_far' };

/** Validate the chosen poll end instant (local datetime or ISO). */
export function validatePollEndsAt(value: string | null | undefined, now: number = Date.now()): PollEndIssue | null {
  const issue = validateFutureDateTime(value, { now, maxDurationMs: MAX_POLL_DURATION_MS });
  if (issue === 'invalid') return { key: 'poll.error_ends_invalid' };
  if (issue === 'past') return { key: 'poll.error_ends_past' };
  if (issue === 'too_far') return { key: 'poll.error_ends_too_far' };
  return null;
}

export type ScheduleIssue = { key: 'composer.error_schedule_invalid' | 'composer.error_schedule_past' };

/** Validate the optional scheduled publish instant. Empty means "publish now". */
export function validateScheduledAt(value: string | null | undefined, now: number = Date.now()): ScheduleIssue | null {
  if (value === null || value === undefined || value.trim() === '') return null;
  const issue = validateFutureDateTime(value, { now });
  if (issue === 'invalid') return { key: 'composer.error_schedule_invalid' };
  if (issue === 'past') return { key: 'composer.error_schedule_past' };
  return null;
}

export function buildPollData(input: {
  active: boolean;
  question: string;
  options: string[];
  /** Legacy relative duration; ignored when `endsAt` is provided. */
  durationMs?: number;
  /** Explicit poll end instant (ISO or local `YYYY-MM-DDTHH:mm`). */
  endsAt?: string | null;
  now?: number;
}): PollData | null {
  if (!input.active) return null;
  const question = input.question.trim();
  const options = input.options.map((option) => option.trim()).filter((option) => option.length > 0);
  if (!question || options.length < 2) return null;
  const now = input.now ?? Date.now();
  let endsAtMs: number;
  if (input.endsAt) {
    if (validatePollEndsAt(input.endsAt, now)) return null;
    const iso = parseDateTimeToIso(input.endsAt);
    if (!iso) return null;
    endsAtMs = Date.parse(iso);
  } else {
    const durationMs = input.durationMs ?? POLL_DEFAULT_DURATION_MS;
    if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > MAX_POLL_DURATION_MS) return null;
    endsAtMs = now + durationMs;
  }
  return { question, options, multipleChoice: false, endsAt: new Date(endsAtMs).toISOString() };
}

export type SubmissionIssue =
  | { key: 'composer.error_file_too_large' }
  | { key: 'composer.error_too_many_media'; max: number }
  | { key: 'composer.error_total_too_large'; max: number };

/** Upload caps enforced at post time; check order matches the legacy controller. */
export function validateSubmission(input: {
  selectedFile: { size: number } | null;
  selectedMedia: Array<{ size: number }>;
  /** Optional poll image; occupies one attachment slot and counts toward size caps. */
  pollImage?: { size: number } | null;
  maxMediaAttachments: number;
  /** Plan-aware overrides; defaults mirror the free plan. */
  maxFileBytes?: number;
  maxTotalBytes?: number;
}): SubmissionIssue | null {
  const maxFileBytes = input.maxFileBytes ?? MAX_MEDIA_FILE_BYTES;
  const maxTotalBytes = input.maxTotalBytes ?? MAX_MEDIA_TOTAL_BYTES;
  const pollImage = input.pollImage ?? null;
  if (input.selectedFile && input.selectedFile.size > maxFileBytes) {
    return { key: 'composer.error_file_too_large' };
  }
  const attachmentCount = (input.selectedFile ? 1 : 0) + input.selectedMedia.length + (pollImage ? 1 : 0);
  if (attachmentCount > input.maxMediaAttachments) {
    return { key: 'composer.error_too_many_media', max: input.maxMediaAttachments };
  }
  for (const file of input.selectedMedia) {
    if (file.size > maxFileBytes) return { key: 'composer.error_file_too_large' };
  }
  if (pollImage && pollImage.size > maxFileBytes) return { key: 'composer.error_file_too_large' };
  const total = input.selectedMedia.reduce((sum, file) => sum + file.size, 0) + (pollImage?.size ?? 0);
  if (total > maxTotalBytes) {
    return { key: 'composer.error_total_too_large', max: Math.floor(maxTotalBytes / (1024 * 1024)) };
  }
  return null;
}

/** Smallest budget worth re-encoding for: below this the result is unwatchable. */
export const MIN_SHRINK_BYTES = 1024 * 1024;

/** Media kinds the browser can re-encode to fit the upload budget. */
export function canShrinkMedia(file: { type: string }): boolean {
  return file.type.startsWith('video/') || file.type.startsWith('audio/');
}

/** Bytes available for one file: the per-file cap and what is left of the post total. */
export function shrinkBudget(input: { maxFileBytes: number; maxTotalBytes: number; usedTotalBytes: number }): number {
  return Math.max(0, Math.min(input.maxFileBytes, input.maxTotalBytes - input.usedTotalBytes));
}
