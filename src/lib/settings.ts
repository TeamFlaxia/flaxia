export type ReplyStyle = 'twitter';

const REPLY_STYLE_KEY = 'flaxia_reply_style';
const NSFW_KEY = 'flaxia_show_nsfw';
const DATA_SAVER_KEY = 'flaxia_data_saver';
const EXPERIMENTAL_FEATURES_KEY = 'flaxia_experimental_features';

export const DATA_SAVER_CHANGE_EVENT = 'flaxia:data-saver-change';
export const EXPERIMENTAL_FEATURES_CHANGE_EVENT = 'flaxia:experimental-features-change';

export function getReplyStyle(): ReplyStyle {
  try {
    const stored = localStorage.getItem(REPLY_STYLE_KEY);
    // Replies are always a nested Twitter-style tree now; rewrite any legacy
    // stored preference ('2ch' or otherwise) so it does not linger.
    if (stored !== null && stored !== 'twitter') {
      try {
        localStorage.setItem(REPLY_STYLE_KEY, 'twitter');
      } catch {}
    }
  } catch {}
  return 'twitter';
}

export function setReplyStyle(_style?: ReplyStyle): void {
  try {
    localStorage.setItem(REPLY_STYLE_KEY, 'twitter');
  } catch {}
}

export function getShowNsfw(): boolean {
  try {
    return localStorage.getItem(NSFW_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setShowNsfw(show: boolean): void {
  try {
    localStorage.setItem(NSFW_KEY, String(show));
  } catch {}
}

export function getDataSaverMode(): boolean {
  try {
    return localStorage.getItem(DATA_SAVER_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setDataSaverMode(enabled: boolean): void {
  try {
    localStorage.setItem(DATA_SAVER_KEY, String(enabled));
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent(DATA_SAVER_CHANGE_EVENT, { detail: enabled }));
  } catch {
    // Non-DOM test environments (e.g. node --test) have no window.
  }
}

/**
 * Master switch for opt-in, unfinished features. Off unless the user enabled
 * it in Settings, so experimental code paths never run by default.
 */
export function getExperimentalFeaturesEnabled(): boolean {
  try {
    return localStorage.getItem(EXPERIMENTAL_FEATURES_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setExperimentalFeaturesEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(EXPERIMENTAL_FEATURES_KEY, String(enabled));
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent(EXPERIMENTAL_FEATURES_CHANGE_EVENT, { detail: enabled }));
  } catch {
    // Non-DOM test environments (e.g. node --test) have no window.
  }
}

/**
 * True when the browser itself requests reduced data usage: the
 * `navigator.connection.saveData` flag (driven by the client's `Save-Data`
 * header) or a slow effective connection type. This is an auto-derived
 * signal — it never writes to localStorage, so the manual toggle stays the
 * single source of truth for the stored preference.
 */
export function isBrowserSaveDataEnabled(): boolean {
  try {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (!conn) return false;
    if (conn.saveData === true) return true;
    const et = conn.effectiveType;
    return et === 'slow-2g' || et === '2g' || et === '3g';
  } catch {
    return false;
  }
}

/**
 * Effective data-saver state used by media/ad/timeline code paths.
 * True when the user toggle is on OR the browser `Save-Data` hint applies.
 */
export function isDataSaverEnabled(): boolean {
  return getDataSaverMode() || isBrowserSaveDataEnabled();
}

/** Playback preferences shared by every VideoPlayer instance. */
export interface VideoPlayerPrefs {
  loop: boolean;
  speed: number;
  /** 0–2; values above 1 need the Web Audio boost path. */
  volume: number;
  muted: boolean;
}

export const VIDEO_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

const VIDEO_PREFS_KEY = 'flaxia_video_prefs';
const VIDEO_RESUME_PREFIX = 'flaxia_video_pos:';

export function getVideoPlayerPrefs(): VideoPlayerPrefs {
  const defaults: VideoPlayerPrefs = { loop: false, speed: 1, volume: 1, muted: false };
  try {
    const raw = localStorage.getItem(VIDEO_PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<VideoPlayerPrefs>;
    const speed =
      typeof parsed.speed === 'number' && (VIDEO_SPEEDS as readonly number[]).includes(parsed.speed) ? parsed.speed : 1;
    const volume =
      typeof parsed.volume === 'number' && Number.isFinite(parsed.volume) ? Math.max(0, Math.min(2, parsed.volume)) : 1;
    return {
      loop: parsed.loop === true,
      speed,
      volume,
      muted: parsed.muted === true,
    };
  } catch {
    return defaults;
  }
}

export function setVideoPlayerPrefs(patch: Partial<VideoPlayerPrefs>): void {
  try {
    const next = { ...getVideoPlayerPrefs(), ...patch };
    localStorage.setItem(VIDEO_PREFS_KEY, JSON.stringify(next));
  } catch {}
}

/** Last playback position in seconds for a post attachment. */
export function getVideoResumePosition(key: string): number {
  if (!key) return 0;
  try {
    const value = Number(localStorage.getItem(VIDEO_RESUME_PREFIX + key));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function setVideoResumePosition(key: string, seconds: number): void {
  if (!key || !Number.isFinite(seconds)) return;
  try {
    localStorage.setItem(VIDEO_RESUME_PREFIX + key, String(Math.floor(seconds)));
  } catch {}
}

export function clearVideoResumePosition(key: string): void {
  if (!key) return;
  try {
    localStorage.removeItem(VIDEO_RESUME_PREFIX + key);
  } catch {}
}

export const TIMELINE_PAGE_SIZE_NORMAL = 20;
export const TIMELINE_PAGE_SIZE_DATA_SAVER = 10;
export const FOR_YOU_BATCH_SIZE_NORMAL = 100;
export const FOR_YOU_BATCH_SIZE_DATA_SAVER = 30;

/** Posts fetched per timeline page — halved in data-saver mode. */
export function getTimelinePageSize(): number {
  return isDataSaverEnabled() ? TIMELINE_PAGE_SIZE_DATA_SAVER : TIMELINE_PAGE_SIZE_NORMAL;
}

/** Posts fetched per client-side ranking batch — smaller in data-saver mode. */
export function getForYouBatchSize(): number {
  return isDataSaverEnabled() ? FOR_YOU_BATCH_SIZE_DATA_SAVER : FOR_YOU_BATCH_SIZE_NORMAL;
}

/** Ad spacing multiplier — ads are deprioritized, not removed, in data-saver mode. */
export const DATA_SAVER_AD_SPACING_MULTIPLIER = 4;
