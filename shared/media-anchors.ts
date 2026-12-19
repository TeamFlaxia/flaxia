/**
 * Media anchors attach an ordinary reply to a moment in one of the post's
 * videos. The reply stays a regular post (thread, notifications, reply_count,
 * moderation); the anchor is playback metadata rendered as a Niconico-style
 * overlay cue.
 *
 * Validation lives here so the API, the composer and the SPA agree on what a
 * valid anchor is.
 */

export const MEDIA_ANCHOR_POSITIONS = ['danmaku', 'top', 'bottom'] as const;
export type MediaAnchorPosition = (typeof MEDIA_ANCHOR_POSITIONS)[number];

/** Fixed palette: the overlay maps these names to the existing post-color classes. */
export const MEDIA_ANCHOR_COLORS = [
  'white',
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'gray',
] as const;
export type MediaAnchorColor = (typeof MEDIA_ANCHOR_COLORS)[number];

/** A comment can point at most three hours into a video. */
export const MAX_MEDIA_ANCHOR_TIME_MS = 3 * 60 * 60 * 1000;
export const MAX_MEDIA_ANCHOR_KEY_LENGTH = 512;
/** The video composer stays shorter than the 200-char reply limit. */
export const MAX_VIDEO_COMMENT_LENGTH = 100;

export interface MediaAnchor {
  attachmentKey: string;
  timeMs: number;
  position: MediaAnchorPosition;
  color: MediaAnchorColor | null;
}

export type MediaAnchorValidation = { ok: true; anchor: MediaAnchor } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validate untrusted anchor input (`media` on the reply commit body, or a
 * client-side draft). `attachmentKey` must be non-empty without control
 * characters; the caller still checks it against the post's video attachments.
 */
export function normalizeMediaAnchor(value: unknown): MediaAnchorValidation {
  if (!isRecord(value)) return { ok: false, error: 'media must be an object' };

  const key = value.attachmentKey;
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_MEDIA_ANCHOR_KEY_LENGTH) {
    return { ok: false, error: 'media.attachmentKey is invalid' };
  }
  if (hasControlCharacters(key)) {
    return { ok: false, error: 'media.attachmentKey is invalid' };
  }

  const timeMs = value.timeMs;
  if (
    typeof timeMs !== 'number' ||
    !Number.isFinite(timeMs) ||
    !Number.isInteger(timeMs) ||
    timeMs < 0 ||
    timeMs > MAX_MEDIA_ANCHOR_TIME_MS
  ) {
    return { ok: false, error: 'media.timeMs is invalid' };
  }

  const position = value.position ?? 'danmaku';
  if (typeof position !== 'string' || !(MEDIA_ANCHOR_POSITIONS as readonly string[]).includes(position)) {
    return { ok: false, error: 'media.position is invalid' };
  }

  const rawColor = value.color ?? null;
  if (
    rawColor !== null &&
    (typeof rawColor !== 'string' || !(MEDIA_ANCHOR_COLORS as readonly string[]).includes(rawColor))
  ) {
    return { ok: false, error: 'media.color is invalid' };
  }

  return {
    ok: true,
    anchor: {
      attachmentKey: key,
      timeMs,
      position: position as MediaAnchorPosition,
      color: rawColor as MediaAnchorColor | null,
    },
  };
}

/** `1:03` / `1:02:03` for composer chips and thread badges. */
export function formatMediaTime(timeMs: number): string {
  if (!Number.isFinite(timeMs) || timeMs < 0) return '0:00';
  const total = Math.floor(timeMs / 1000);
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** True when a stored media key looks like a video (legacy single-media posts). */
export function isVideoMediaKey(key: string): boolean {
  return key.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(key);
}
