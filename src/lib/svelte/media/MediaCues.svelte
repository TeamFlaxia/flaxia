<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
// biome-ignore-all lint/correctness/noUnusedImports: Svelte markup reads these
import { onDestroy, untrack } from 'svelte';
import type { MediaCue } from '../../../../shared/post-cues.ts';
import { renderCueInlineHtml, renderMathElements } from '../../../components/PostText.js';

interface Props {
  cues?: MediaCue[] | null;
}

let { cues }: Props = $props();

const DANMAKU_DURATION_MS = 5000;
const SUBTITLE_DURATION_MS = 4000;
const SUBTITLE_FADE_MS = 200;
const STILL_DURATION_MS = 2000;
const SEEK_JUMP_MS = 1000;
const LANE_HEIGHT = 30;
const TOP_OFFSET_PX = 12;
const BOTTOM_OFFSET_PX = 56; // above the control bar
/** A comment arriving behind the playhead still shows once (poll + latency). */
const LATE_CUE_GRACE_MS = 15000;

interface ActiveCue {
  id: number;
  cueKey: string;
  kind: MediaCue['kind'];
  text: string;
  html: string | null;
  color: string | null;
  out: boolean;
  top: string;
  bottom: string;
  reduced: boolean;
  /** Video timestamp when this cue should disappear (null while fading out). */
  expiresAtMs: number | null;
}

let root = $state<HTMLDivElement>();
let active = $state<ActiveCue[]>([]);
let srcCues = $state<MediaCue[]>(cues ?? []);

const richHtml = new Map<string, string>();
const pendingHtml = new Set<string>();
// Follow the OS setting live: media can play while the preference changes.
let reducedMotion = $state(
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
);

$effect(() => {
  if (typeof window === 'undefined') return;
  const query = window.matchMedia('(prefers-reduced-motion: reduce)');
  const onChange = () => {
    reducedMotion = query.matches;
  };
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
});

const timers = new Map<number, ReturnType<typeof setTimeout>>();
const laneBusyUntil: number[] = [];
let topCount = 0;
let bottomCount = 0;
let prevMs: number | null = null;
let nextId = 0;
let destroyed = false;
/** Last playback rate reported by the player; 0 means paused. */
let playbackRate = 1;
/** Last video timestamp; cue lifetimes live on the video-time axis. */
let lastVideoMs = 0;

function cueKey(cue: MediaCue, index: number): string {
  return cue.id ?? `cue:${cue.timeMs}:${cue.text}:${index}`;
}

/**
 * Replace the cue list. Used by the video comment overlay when polling
 * delivers new viewer comments; in-flight cues are left alone.
 */
export function setCues(next: MediaCue[] | null | undefined): void {
  // Callers drive this from effects (the video comment overlay rebuilds its
  // list reactively). Reading srcCues/active here would make the caller's
  // effect depend on the state this method writes, so it would invalidate
  // itself forever. An imperative entry point must not leak dependencies.
  untrack(() => {
    const previous = new Set(srcCues.map((cue, index) => cueKey(cue, index)));
    srcCues = next ?? [];
    const now = prevMs;
    if (now === null) return;
    for (let i = 0; i < srcCues.length; i++) {
      const key = cueKey(srcCues[i], i);
      if (previous.has(key)) continue;
      const at = srcCues[i].timeMs;
      // A comment posted at the current position can be fetched after the
      // playhead passed it; show it instead of dropping it forever. The grace
      // is in video time, so it widens with the playback rate.
      const grace = LATE_CUE_GRACE_MS * Math.max(playbackRate, 1);
      if (at <= now && now - at <= grace) spawn(srcCues[i], i);
    }
  });
}

function setTimer(id: number, timer: ReturnType<typeof setTimeout>): void {
  timers.set(id, timer);
}

function clearTimer(id: number): void {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
}

function release(cue: ActiveCue): void {
  clearTimer(cue.id);
  active = active.filter((item) => item.id !== cue.id);
  if (cue.kind === 'top') topCount = Math.max(0, topCount - 1);
  else if (cue.kind === 'bottom') bottomCount = Math.max(0, bottomCount - 1);
}

function destroyActive(): void {
  for (const cue of active) clearTimer(cue.id);
  active = [];
  topCount = 0;
  bottomCount = 0;
  // Lane deadlines are video-time based; without this a seek leaves every
  // lane "busy" until the old deadlines pass and new comments are dropped.
  laneBusyUntil.length = 0;
}

/**
 * Retime in-flight animations when the player changes speed or pauses.
 * Cue lifetimes are tracked in video time, so only the CSS motion needs to
 * follow the element's playback rate.
 */
function applyRate(next: number): void {
  const normalized = Number.isFinite(next) ? Math.max(0, next) : 1;
  if (normalized === playbackRate) return;
  playbackRate = normalized;
  if (!root) return;
  for (const node of root.querySelectorAll<HTMLElement>('.media-cue--fly, .media-cue--still')) {
    for (const animation of node.getAnimations()) {
      if (normalized <= 0) {
        animation.pause();
      } else {
        animation.updatePlaybackRate(normalized);
        if (animation.playState === 'paused') animation.play();
      }
    }
  }
}

/** Release cues whose video-time lifetime has elapsed. */
function expireCues(ms: number): void {
  for (const cue of active) {
    const expiresAt = cue.expiresAtMs;
    if (expiresAt === null || expiresAt > ms) continue;
    cue.expiresAtMs = null;
    if (cue.kind === 'danmaku') {
      release(cue);
      continue;
    }
    cue.out = true;
    setTimer(
      cue.id,
      setTimeout(() => release(cue), SUBTITLE_FADE_MS / Math.max(playbackRate, 0.25)),
    );
  }
}

function prefetch(cue: MediaCue, key: string): void {
  if (richHtml.has(key) || pendingHtml.has(key)) return;
  pendingHtml.add(key);
  renderCueInlineHtml(cue.text)
    .then((html) => {
      richHtml.set(key, html);
      const target = active.find((item) => item.cueKey === key);
      if (target) target.html = html;
    })
    .catch(() => {})
    .finally(() => pendingHtml.delete(key));
}

function spawn(cue: MediaCue, cueIndex: number): void {
  if (destroyed) return;
  const key = cueKey(cue, cueIndex);
  const id = nextId++;
  const still = cue.kind === 'danmaku' && reducedMotion;
  const item: ActiveCue = {
    id,
    cueKey: key,
    kind: cue.kind,
    text: cue.text,
    html: richHtml.get(key) ?? null,
    color: cue.color ?? null,
    out: false,
    top: '',
    bottom: '',
    reduced: reducedMotion,
    // Lifetimes are checked against the video clock in update(), so a paused
    // video freezes its comments instead of letting them expire off-screen.
    expiresAtMs:
      lastVideoMs + (cue.kind === 'danmaku' ? (still ? STILL_DURATION_MS : DANMAKU_DURATION_MS) : SUBTITLE_DURATION_MS),
  };

  if (still) {
    active = [...active, item];
    prefetch(cue, key);
    return;
  }

  // Keep fixed subtitles inside the player: beyond the lane count they would
  // stack past the bottom edge.
  const stackLimit = root ? Math.max(1, Math.floor(root.clientHeight / LANE_HEIGHT) - 1) : 8;
  if (cue.kind === 'top') {
    item.top = `${TOP_OFFSET_PX + Math.min(topCount, stackLimit) * LANE_HEIGHT}px`;
    topCount += 1;
  } else if (cue.kind === 'bottom') {
    item.bottom = `${BOTTOM_OFFSET_PX + Math.min(bottomCount, stackLimit) * LANE_HEIGHT}px`;
    bottomCount += 1;
  }

  active = [...active, item];
  prefetch(cue, key);
}

function cueClass(cue: ActiveCue): string {
  const color = cue.color && cue.color !== 'white' ? ` post-color--${cue.color}` : '';
  return `media-cue media-cue--${cue.kind}${color}`;
}

// Svelte action: runs once after the cue node is in the DOM, when it can be
// measured against the player height.
function fly(node: HTMLElement, cue: ActiveCue): void {
  if (cue.kind !== 'danmaku' || cue.reduced || !root) return;
  const containerWidth = root.clientWidth;
  if (containerWidth <= 0) {
    release(cue);
    return;
  }
  const width = node.offsetWidth;
  const laneCount = Math.max(1, Math.floor(root.clientHeight / LANE_HEIGHT));
  // Lane occupancy is measured on the video clock so it stays correct when
  // the playback rate changes or the video is paused.
  const now = lastVideoMs;
  let lane = -1;
  for (let i = 0; i < laneCount; i++) {
    if ((laneBusyUntil[i] ?? 0) <= now) {
      lane = i;
      break;
    }
  }
  if (lane === -1) {
    // Every lane busy: drop the cue rather than stack unreadably.
    release(cue);
    return;
  }
  laneBusyUntil[lane] = now + (DANMAKU_DURATION_MS * width) / (containerWidth + width) + 200;
  node.style.top = `${lane * LANE_HEIGHT}px`;
  node.style.setProperty('--cue-from', `${containerWidth}px`);
  node.style.setProperty('--cue-to', `${-width}px`);
  // One danmaku crosses in DANMAKU_DURATION_MS of video time, so a 2x video
  // flies it in half the wall-clock time.
  const rate = playbackRate > 0 ? playbackRate : 1;
  node.style.setProperty('--cue-duration', `${DANMAKU_DURATION_MS / rate}ms`);
  node.classList.add('media-cue--fly');
  node.addEventListener('animationend', () => release(cue), { once: true });
}

// Upgrade math placeholders once a cue body's inline HTML arrives.
$effect(() => {
  if (!root) return;
  for (const cue of active) {
    if (!cue.html) continue;
    const node = root.querySelector<HTMLElement>(`[data-cue-id="${cue.id}"]`);
    if (!node || node.dataset.mathReady === '1') continue;
    node.dataset.mathReady = '1';
    renderMathElements(node);
  }
});

/**
 * Drive the overlay from the media clock. `rate` is the element's
 * playbackRate (0 while paused); it retimes flying comments and keeps the
 * seek detector from mistaking a slow timeupdate at 2x for a seek.
 */
export function update(currentTimeSeconds: number, rate = 1): void {
  if (destroyed) return;
  applyRate(rate);
  const ms = currentTimeSeconds * 1000;
  lastVideoMs = ms;
  expireCues(ms);

  if (prevMs === null) {
    // First observation: fire only cues near the playhead. A resumed video
    // can start minutes in, and replaying every skipped comment would flood
    // the overlay.
    const grace = LATE_CUE_GRACE_MS * Math.max(playbackRate, 1);
    for (let i = 0; i < srcCues.length; i++) {
      const at = srcCues[i].timeMs;
      if (at <= ms && ms - at <= grace) spawn(srcCues[i], i);
    }
    prevMs = ms;
    return;
  }

  // A delayed timeupdate at a high rate is normal: scale the jump limit with
  // the rate. Any backward move is a seek or a loop restart.
  const jumpLimit = SEEK_JUMP_MS * Math.max(playbackRate, 1);
  const previous = prevMs;
  if (ms < previous - 100 || ms - previous > jumpLimit) {
    // Seek or replay: in-flight cues are dropped and skipped cues never fire.
    destroyActive();
    // Leave the exact target position un-consumed so the cue the viewer
    // seeked to (thread chip, resume point) still fires on the next tick,
    // without replaying everything before it.
    prevMs = ms - 1;
    return;
  }
  for (let i = 0; i < srcCues.length; i++) {
    const at = srcCues[i].timeMs;
    if (at > prevMs && at <= ms) spawn(srcCues[i], i);
  }
  prevMs = ms;
}

onDestroy(() => {
  destroyed = true;
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
});
</script>

<div bind:this={root} class="media-cues" aria-hidden="true">
  {#each active as cue (cue.id)}
    <div
      class={cueClass(cue)}
      class:media-cue--out={cue.out}
      class:media-cue--still={cue.kind === 'danmaku' && cue.reduced}
      data-cue-id={cue.id}
      style:top={cue.kind === 'top' ? cue.top : undefined}
      style:bottom={cue.kind === 'bottom' ? cue.bottom : undefined}
      use:fly={cue}
    >
      {#if cue.html !== null}{@html cue.html}{:else}{cue.text}{/if}
    </div>
  {/each}
</div>
