<script lang="ts">
import { onMount, type Snippet } from 'svelte';
import { t } from '../../lib/i18n.ts';
import {
  clearVideoResumePosition,
  getVideoPlayerPrefs,
  getVideoResumePosition,
  isDataSaverEnabled,
  setVideoPlayerPrefs,
  setVideoResumePosition,
  VIDEO_SPEEDS,
} from '../../lib/settings.ts';

interface Props {
  videoUrl: string;
  cueElement: HTMLElement | null;
  onCueTime: (time: number) => void;
  /** Stable key (post + attachment) used to remember the playback position. */
  positionKey?: string;
  /** Extra control-bar action, e.g. the comment composer trigger. */
  commentsAction?: Snippet;
}

let { videoUrl, cueElement, onCueTime, positionKey, commentsAction }: Props = $props();

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function svgIcon(paths: string, viewBox = '0 0 24 24'): string {
  return `<svg viewBox="${viewBox}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

const ICONS = {
  play: svgIcon('<polygon points="6 3 20 12 6 21 6 3"/>'),
  pause: svgIcon('<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'),
  volumeHigh: svgIcon('<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>'),
  volumeLow: svgIcon('<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>'),
  volumeMuted: svgIcon(
    '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>',
  ),
  fullscreen: svgIcon(
    '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
  ),
  fullscreenExit: svgIcon(
    '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="3" x2="21" y2="3"/><line x1="10" y1="14" x2="3" y2="21"/>',
  ),
  pip: svgIcon('<rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="12" width="8" height="6" rx="1"/>'),
  loop: svgIcon(
    '<path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  ),
} as const;

const SEEK_STEP_SECONDS = 10;
const RESUME_MIN_SECONDS = 5;
const RESUME_END_MARGIN_SECONDS = 10;

let videoEl: HTMLVideoElement;
let seekbarTrack: HTMLDivElement;
let cueHost: HTMLDivElement;
let root: HTMLDivElement;
let speedMenuWrap: HTMLDivElement;
let previewVideo: HTMLVideoElement | null = null;
let previewCanvas: HTMLCanvasElement | null = null;

let playing = $state(false);
let ended = $state(false);
let muted = $state(false);
let volume = $state(1);
let currentTime = $state(0);
let duration = $state(0);
let bufferedEnd = $state(0);
let loading = $state(true);
let failed = $state(false);
let loaded = $state(false);
let fullscreen = $state(false);
let dragging = $state(false);
let controlsHidden = $state(false);
let loop = $state(false);
let speed = $state(1);
let speedMenuOpen = $state(false);
let pipActive = $state(false);
let pipSupported = $state(false);
let canBoost = $state(false);
let previewEnabled = $state(false);
let hoverTime = $state<number | null>(null);
let hoverPct = $state(0);
let seekFlash = $state<{ side: 'left' | 'right'; delta: number } | null>(null);
let volumeFlash = $state<number | null>(null);

let hideTimer: ReturnType<typeof setTimeout> | null = null;
let previewTimer: ReturnType<typeof setTimeout> | null = null;
let tapTimer: ReturnType<typeof setTimeout> | null = null;
let flashTimer: ReturnType<typeof setTimeout> | null = null;
let volumeFlashTimer: ReturnType<typeof setTimeout> | null = null;
let lastSavedAt = 0;
let lastTap = 0;
let lastTapX = 0;
let audioCtx: AudioContext | null = null;
let gainNode: GainNode | null = null;
let touchTrack: { x: number; y: number; localX: number; volume: number; mode: 'idle' | 'volume' } | null = null;

let progressPct = $derived(duration ? (currentTime / duration) * 100 : 0);
let bufferedPct = $derived(duration ? (bufferedEnd / duration) * 100 : 0);
let playIcon = $derived(playing && !ended ? ICONS.pause : ICONS.play);
let volumeIcon = $derived(
  muted || volume === 0 ? ICONS.volumeMuted : volume < 0.5 ? ICONS.volumeLow : ICONS.volumeHigh,
);
let sliderMax = $derived(canBoost ? 2 : 1);

// The cue host's content can arrive after mount (video comments mount once the
// data-saver placeholder is confirmed), so append reactively instead of once.
let appendedCueElement: HTMLElement | null = null;
$effect(() => {
  const host = cueHost;
  const next = cueElement ?? null;
  if (!host) return;
  if (appendedCueElement && appendedCueElement !== next) {
    appendedCueElement.remove();
    appendedCueElement = null;
  }
  if (!next || appendedCueElement === next) return;
  host.appendChild(next);
  appendedCueElement = next;
});

onMount(() => {
  const prefs = getVideoPlayerPrefs();
  loop = prefs.loop;
  speed = prefs.speed;
  volume = prefs.volume;
  muted = prefs.muted;
  videoEl.loop = loop;
  videoEl.playbackRate = speed;
  videoEl.volume = Math.min(1, volume);
  videoEl.muted = muted;

  try {
    canBoost = new URL(videoUrl, location.href).origin === location.origin;
  } catch {
    canBoost = false;
  }
  if (!canBoost) volume = Math.min(1, volume);

  pipSupported =
    document.pictureInPictureEnabled === true && typeof videoEl.requestPictureInPicture === 'function';
  previewEnabled =
    window.matchMedia('(hover: hover) and (pointer: fine)').matches && !isDataSaverEnabled();
  if (previewEnabled && previewVideo) {
    previewVideo.src = videoUrl;
    previewVideo.preload = 'metadata';
  }


  videoEl.src = videoUrl;
  videoEl.load();
  showControls();

  const onFullscreenChange = () => (fullscreen = !!document.fullscreenElement);
  const onDocMove = (e: MouseEvent) => {
    if (dragging) seekTo(e.clientX);
  };
  const onDocUp = () => {
    if (!dragging) return;
    dragging = false;
    resetHideTimer();
  };
  const onPageHide = () => savePosition(true);
  const onEnterPip = () => (pipActive = true);
  const onLeavePip = () => (pipActive = false);
  // Thread replies carry their anchor as a chip; clicking it seeks the player
  // that owns the same video.
  const onSeekMedia = (event: Event) => {
    const detail = (event as CustomEvent<{ postId?: string; attachmentKey?: string; timeMs?: number }>).detail;
    if (!detail || typeof detail.timeMs !== 'number' || !positionKey) return;
    if (!detail.postId || !positionKey.startsWith(`${detail.postId}:`)) return;
    if (detail.attachmentKey && positionKey !== `${detail.postId}:${detail.attachmentKey}`) return;
    videoEl.currentTime = Math.max(0, detail.timeMs / 1000);
    currentTime = videoEl.currentTime;
    onCueTime(currentTime);
    void videoEl.play().catch(() => {});
  };

  document.addEventListener('fullscreenchange', onFullscreenChange);
  window.addEventListener('flaxia:seek-media', onSeekMedia);
  document.addEventListener('mousemove', onDocMove);
  document.addEventListener('mouseup', onDocUp);
  window.addEventListener('pagehide', onPageHide);
  videoEl.addEventListener('enterpictureinpicture', onEnterPip);
  videoEl.addEventListener('leavepictureinpicture', onLeavePip);

  return () => {
    if (hideTimer) clearTimeout(hideTimer);
    if (previewTimer) clearTimeout(previewTimer);
    if (tapTimer) clearTimeout(tapTimer);
    if (flashTimer) clearTimeout(flashTimer);
    if (volumeFlashTimer) clearTimeout(volumeFlashTimer);
    savePosition(true);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('mousemove', onDocMove);
    document.removeEventListener('mouseup', onDocUp);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('flaxia:seek-media', onSeekMedia);
    videoEl.removeEventListener('enterpictureinpicture', onEnterPip);
    videoEl.removeEventListener('leavepictureinpicture', onLeavePip);
    if (previewVideo) {
      previewVideo.removeAttribute('src');
      previewVideo.load();
    }
    const ctx = audioCtx;
    audioCtx = null;
    gainNode = null;
    if (ctx) void ctx.close().catch(() => {});
  };
});

function resetHideTimer(): void {
  if (hideTimer) clearTimeout(hideTimer);
  if (!videoEl.paused)
    hideTimer = setTimeout(() => {
      if (!videoEl.paused && !dragging) controlsHidden = true;
    }, 3000);
}

function showControls(): void {
  controlsHidden = false;
  resetHideTimer();
}

function hideControls(): void {
  if (!videoEl.paused && !dragging) controlsHidden = true;
}

function maybeHideControls(): void {
  if (!videoEl.paused) hideControls();
}

function togglePlay(): void {
  if (videoEl.paused || videoEl.ended) void videoEl.play().catch(() => {});
  else videoEl.pause();
}

function seekTo(clientX: number): void {
  if (!videoEl.duration) return;
  const rect = seekbarTrack.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  videoEl.currentTime = ratio * videoEl.duration;
  currentTime = videoEl.currentTime;
  onCueTime(currentTime);
}

function seekBy(delta: number): void {
  if (!Number.isFinite(videoEl.duration)) return;
  videoEl.currentTime = Math.max(0, Math.min(videoEl.duration, videoEl.currentTime + delta));
  currentTime = videoEl.currentTime;
  onCueTime(currentTime);
  seekFlash = { side: delta < 0 ? 'left' : 'right', delta };
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (seekFlash = null), 650);
  showControls();
}

function applyVolume(): void {
  if (!videoEl) return;
  videoEl.muted = muted;
  videoEl.volume = Math.min(1, volume);
  if (gainNode) gainNode.gain.value = Math.max(1, volume);
}

function ensureAudioGraph(): void {
  if (!canBoost || audioCtx || !videoEl) return;
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    audioCtx = new Ctor();
    const source = audioCtx.createMediaElementSource(videoEl);
    gainNode = audioCtx.createGain();
    gainNode.gain.value = Math.max(1, volume);
    source.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => {});
  } catch {
    audioCtx = null;
    gainNode = null;
    canBoost = false;
    volume = Math.min(1, volume);
    applyVolume();
  }
}

function setVolume(next: number, persist = true): void {
  volume = Math.max(0, Math.min(canBoost ? 2 : 1, next));
  muted = false;
  if (volume > 1) ensureAudioGraph();
  applyVolume();
  // Swipe gestures update on every move; they persist once on release.
  if (persist) setVideoPlayerPrefs({ volume, muted });
}

function toggleMute(): void {
  muted = !muted;
  if (videoEl) videoEl.muted = muted;
  setVideoPlayerPrefs({ muted });
}

function showVolumeFlash(): void {
  volumeFlash = volume;
  if (volumeFlashTimer) clearTimeout(volumeFlashTimer);
  volumeFlashTimer = setTimeout(() => (volumeFlash = null), 700);
}

function setSpeed(next: number): void {
  speed = next;
  if (videoEl) videoEl.playbackRate = next;
  setVideoPlayerPrefs({ speed: next });
  speedMenuOpen = false;
}

function toggleLoop(): void {
  loop = !loop;
  if (videoEl) videoEl.loop = loop;
  setVideoPlayerPrefs({ loop });
}

async function togglePip(): Promise<void> {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else if (pipSupported) await videoEl.requestPictureInPicture();
  } catch {}
}

function toggleFullscreen(): void {
  if (!document.fullscreenElement) void root.requestFullscreen().catch(() => {});
  else void document.exitFullscreen().catch(() => {});
}

function retry(): void {
  failed = false;
  loading = true;
  videoEl.src = `${videoUrl}${videoUrl.includes('?') ? '&' : '?'}_=${Date.now()}`;
  videoEl.load();
}

function savePosition(force = false): void {
  if (!positionKey || !videoEl || ended) return;
  if (!Number.isFinite(videoEl.duration) || videoEl.duration <= RESUME_MIN_SECONDS * 2) return;
  const now = Date.now();
  if (!force && now - lastSavedAt < 2000) return;
  lastSavedAt = now;
  const time = videoEl.currentTime;
  if (!Number.isFinite(time) || time < RESUME_MIN_SECONDS) return;
  setVideoResumePosition(positionKey, time);
}

function restorePosition(): void {
  if (!positionKey || !videoEl) return;
  const saved = getVideoResumePosition(positionKey);
  if (!(saved > RESUME_MIN_SECONDS)) return;
  if (!Number.isFinite(videoEl.duration) || saved >= videoEl.duration - RESUME_END_MARGIN_SECONDS) return;
  // Establish the cue clock at 0 first: the overlay treats a >1s jump as a
  // seek, so it resets instead of firing every cue between 0 and `saved`.
  onCueTime(0);
  videoEl.currentTime = saved;
  currentTime = saved;
  onCueTime(saved);
}

function onSeekHover(e: PointerEvent): void {
  if (e.pointerType !== 'mouse' || !seekbarTrack || !duration) return;
  const rect = seekbarTrack.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  hoverPct = ratio * 100;
  hoverTime = ratio * duration;
  if (!previewEnabled || !previewVideo) return;
  if (previewTimer) clearTimeout(previewTimer);
  const target = hoverTime;
  previewTimer = setTimeout(() => {
    previewTimer = null;
    if (!previewVideo || !Number.isFinite(target)) return;
    try {
      previewVideo.currentTime = target;
    } catch {}
  }, 120);
}

function clearHover(): void {
  hoverTime = null;
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = null;
}

function drawPreview(): void {
  if (!previewVideo || !previewCanvas) return;
  if (previewVideo.readyState < 2 || !previewVideo.videoWidth || !previewVideo.videoHeight) return;
  const ctx = previewCanvas.getContext('2d');
  if (!ctx) return;
  const cw = previewCanvas.width;
  const ch = previewCanvas.height;
  const scale = Math.min(cw / previewVideo.videoWidth, ch / previewVideo.videoHeight);
  const w = previewVideo.videoWidth * scale;
  const h = previewVideo.videoHeight * scale;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(previewVideo, (cw - w) / 2, (ch - h) / 2, w, h);
}

function handlePointerDown(e: PointerEvent): void {
  if (e.pointerType !== 'touch' || !root) return;
  const rect = root.getBoundingClientRect();
  touchTrack = {
    x: e.clientX,
    y: e.clientY,
    localX: e.clientX - rect.left,
    volume,
    mode: 'idle',
  };
}

function handlePointerMove(e: PointerEvent): void {
  if (e.pointerType !== 'touch' || !touchTrack || !root) return;
  const dx = e.clientX - touchTrack.x;
  const dy = e.clientY - touchTrack.y;
  if (
    touchTrack.mode === 'idle' &&
    Math.abs(dy) > 12 &&
    Math.abs(dy) > Math.abs(dx) &&
    touchTrack.localX > root.clientWidth / 2
  ) {
    touchTrack.mode = 'volume';
  }
  if (touchTrack.mode !== 'volume') return;
  e.preventDefault();
  setVolume(touchTrack.volume - (dy / Math.max(root.clientHeight, 1)) * 2, false);
  showVolumeFlash();
}

function handlePointerUp(e: PointerEvent): void {
  if (e.pointerType === 'touch') {
    const track = touchTrack;
    touchTrack = null;
    if (!track) return;
    if (track.mode === 'volume') {
      setVideoPlayerPrefs({ volume, muted });
      return;
    }
    const dx = e.clientX - track.x;
    const dy = e.clientY - track.y;
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) return;
    const now = Date.now();
    const width = root?.clientWidth ?? 0;
    if (now - lastTap < 300 && Math.abs(track.localX - lastTapX) < 80) {
      if (tapTimer) {
        clearTimeout(tapTimer);
        tapTimer = null;
      }
      lastTap = 0;
      if (track.localX < width / 3) seekBy(-SEEK_STEP_SECONDS);
      else if (track.localX > (width * 2) / 3) seekBy(SEEK_STEP_SECONDS);
      else togglePlay();
      return;
    }
    lastTap = now;
    lastTapX = track.localX;
    tapTimer = setTimeout(() => {
      tapTimer = null;
      lastTap = 0;
      if (controlsHidden) showControls();
      else hideControls();
    }, 280);
    return;
  }
  if (e.pointerType === 'mouse' && e.button === 0) {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button')) return;
    togglePlay();
  }
}

function handlePointerCancel(): void {
  touchTrack = null;
}

function handleWindowPointerDown(e: PointerEvent): void {
  if (!speedMenuOpen) return;
  const target = e.target as Node | null;
  if (speedMenuWrap && target && speedMenuWrap.contains(target)) return;
  speedMenuOpen = false;
}

function onKeydown(e: KeyboardEvent): void {
  switch (e.key) {
    case ' ':
    case 'k':
      e.preventDefault();
      togglePlay();
      break;
    case 'ArrowLeft':
      e.preventDefault();
      videoEl.currentTime = Math.max(0, videoEl.currentTime - 5);
      currentTime = videoEl.currentTime;
      break;
    case 'ArrowRight':
      e.preventDefault();
      videoEl.currentTime = Math.min(videoEl.duration || 0, videoEl.currentTime + 5);
      currentTime = videoEl.currentTime;
      break;
    case 'ArrowUp':
      e.preventDefault();
      setVolume(volume + 0.1);
      break;
    case 'ArrowDown':
      e.preventDefault();
      setVolume(volume - 0.1);
      break;
    case 'f':
      e.preventDefault();
      toggleFullscreen();
      break;
    case 'm':
      e.preventDefault();
      toggleMute();
      break;
    case 'p':
      e.preventDefault();
      void togglePip();
      break;
    case 'l':
      e.preventDefault();
      toggleLoop();
      break;
    case 'Escape':
      if (speedMenuOpen) speedMenuOpen = false;
      break;
  }
}
</script>

<svelte:window onpointerdown={handleWindowPointerDown} />

<div
  bind:this={root}
  class="video-player"
  class:video-player--loaded={loaded}
  class:video-player--scrubbing={dragging}
  tabindex="0"
  onmousemove={showControls}
  onmouseenter={showControls}
  onmouseleave={maybeHideControls}
  onfocus={showControls}
  onblur={maybeHideControls}
  onkeydown={onKeydown}
>
  <video
    bind:this={videoEl}
    class="video-player-element"
    preload="metadata"
    playsinline
    controlslist="nodownload"
    oncontextmenu={(e) => e.preventDefault()}
    onloadstart={() => { loading = true; failed = false; }}
    oncanplay={() => (loading = false)}
    onwaiting={() => (loading = true)}
    onplaying={() => {
      loading = false;
      playing = true;
      ended = false;
      if (audioCtx?.state === 'suspended') void audioCtx.resume().catch(() => {});
    }}
    onplay={() => { playing = true; ended = false; }}
    onpause={() => { playing = false; showControls(); savePosition(true); }}
    onended={() => {
      ended = true;
      playing = false;
      showControls();
      if (positionKey) clearVideoResumePosition(positionKey);
    }}
    ontimeupdate={() => {
      currentTime = videoEl.currentTime;
      if (videoEl.buffered.length > 0) bufferedEnd = videoEl.buffered.end(videoEl.buffered.length - 1);
      onCueTime(currentTime);
      savePosition();
    }}
    onprogress={() => {
      if (videoEl.buffered.length > 0) bufferedEnd = videoEl.buffered.end(videoEl.buffered.length - 1);
    }}
    onloadedmetadata={() => {
      duration = videoEl.duration;
      loaded = true;
      restorePosition();
    }}
    onerror={() => { failed = true; loading = false; }}
    onvolumechange={() => { muted = videoEl.muted; }}
  ></video>

  <!-- Hidden second decoder for seek-bar frame previews; src is only set
       when previews are enabled (desktop, no data saver). -->
  <video
    bind:this={previewVideo}
    class="video-player-preview-source"
    muted
    playsinline
    aria-hidden="true"
    onseeked={drawPreview}
  ></video>

  {#if failed}
    <div class="video-player-error" style="display:flex;">
      <div class="video-player-error-content">
        <span class="video-player-error-text">{t('video_player.load_failed')}</span>
        <button class="video-player-retry-btn" type="button" onclick={retry}>{t('video_player.retry')}</button>
      </div>
    </div>
  {/if}

  {#if loading && !failed}
    <div class="video-player-loading" style="display:flex;">
      <div class="video-player-spinner"></div>
    </div>
  {/if}

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="video-player-overlay"
    style:opacity={controlsHidden ? '0' : '1'}
    style:display={failed ? 'none' : ''}
    onpointerdown={handlePointerDown}
    onpointermove={handlePointerMove}
    onpointerup={handlePointerUp}
    onpointercancel={handlePointerCancel}
  >
    <button
      class="video-player-big-play"
      type="button"
      aria-label={playing && !ended ? t('video_player.pause') : t('video_player.play')}
      style:display={playing && !ended ? 'none' : 'flex'}
      onclick={(e) => { e.stopPropagation(); togglePlay(); }}
    >
      {@html ICONS.play}
    </button>
  </div>

  {#if seekFlash}
    <div class="video-player-seek-flash video-player-seek-flash--{seekFlash.side}" aria-hidden="true">
      <span class="video-player-seek-flash-arrow">{seekFlash.side === 'left' ? '«' : '»'}</span>
      <span>{seekFlash.delta > 0 ? `+${seekFlash.delta}` : seekFlash.delta}s</span>
      <span class="video-player-seek-flash-time">{formatTime(currentTime)}</span>
    </div>
  {/if}

  {#if volumeFlash !== null}
    <div class="video-player-volume-flash" aria-hidden="true">
      {t('video_player.volume')} {Math.round(volumeFlash * 100)}%
    </div>
  {/if}

  <div class="video-player-controls" class:video-player-controls--hidden={controlsHidden} style:display={failed ? 'none' : ''}>
    <div class="video-player-seekbar-row">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="video-player-seekbar"
        bind:this={seekbarTrack}
        onpointermove={onSeekHover}
        onpointerleave={clearHover}
        onmousedown={(e) => { e.preventDefault(); dragging = true; seekTo(e.clientX); }}
        ontouchstart={(e) => { e.preventDefault(); dragging = true; seekTo(e.touches[0].clientX); }}
        ontouchmove={(e) => { if (dragging) { e.preventDefault(); seekTo(e.touches[0].clientX); } }}
        ontouchend={() => { dragging = false; resetHideTimer(); }}
      >
        <div class="video-player-seekbar-track">
          <div class="video-player-seekbar-buffered" style:width={`${bufferedPct}%`}></div>
          <div class="video-player-seekbar-progress" style:width={`${progressPct}%`}></div>
          <div class="video-player-seekbar-thumb" style:left={`${progressPct}%`}></div>
        </div>
        {#if hoverTime !== null}
          <div class="video-player-seek-hover" style:left={`${hoverPct}%`}>
            {#if previewEnabled}
              <canvas bind:this={previewCanvas} class="video-player-seek-preview" width="160" height="90"></canvas>
            {/if}
            <span class="video-player-seek-hover-time">{formatTime(hoverTime)}</span>
          </div>
        {/if}
      </div>
    </div>
    <div class="video-player-buttons-row">
      <button
        class="video-player-btn video-player-btn-play"
        type="button"
        aria-label={playing && !ended ? t('video_player.pause') : t('video_player.play')}
        onclick={(e) => { e.stopPropagation(); togglePlay(); }}
      >
        {@html playIcon}
      </button>
      <span class="video-player-time">{formatTime(currentTime)}</span>
      <span class="video-player-time-sep">/</span>
      <span class="video-player-time">{formatTime(duration)}</span>
      <div class="video-player-spacer"></div>
      {#if commentsAction}
        {@render commentsAction()}
      {/if}
      <div class="video-player-volume-wrap">
        <button
          class="video-player-btn video-player-volume-btn"
          type="button"
          aria-label={muted ? t('video_player.unmute') : t('video_player.mute')}
          onclick={(e) => { e.stopPropagation(); toggleMute(); }}
        >
          {@html volumeIcon}
        </button>
        <input
          class="video-player-volume-slider"
          type="range"
          min="0"
          max={sliderMax}
          step="0.05"
          value={volume}
          aria-label={t('video_player.volume')}
          oninput={(e) => setVolume(parseFloat(e.currentTarget.value))}
        />
      </div>
      <div class="video-player-speed-wrap" bind:this={speedMenuWrap}>
        <button
          class="video-player-btn video-player-speed-btn"
          type="button"
          aria-label={t('video_player.speed')}
          aria-haspopup="menu"
          aria-expanded={speedMenuOpen}
          onclick={(e) => { e.stopPropagation(); speedMenuOpen = !speedMenuOpen; }}
        >
          {speed}x
        </button>
        {#if speedMenuOpen}
          <div class="video-player-speed-menu" role="menu">
            {#each VIDEO_SPEEDS as option}
              <button
                type="button"
                role="menuitem"
                class="video-player-speed-item"
                class:video-player-speed-item--active={option === speed}
                onclick={(e) => { e.stopPropagation(); setSpeed(option); }}
              >
                {option}x
              </button>
            {/each}
          </div>
        {/if}
      </div>
      <button
        class="video-player-btn"
        class:video-player-btn--active={loop}
        type="button"
        aria-label={t('video_player.loop')}
        aria-pressed={loop}
        onclick={(e) => { e.stopPropagation(); toggleLoop(); }}
      >
        {@html ICONS.loop}
      </button>
      {#if pipSupported}
        <button
          class="video-player-btn"
          class:video-player-btn--active={pipActive}
          type="button"
          aria-label={t('video_player.pip')}
          onclick={(e) => { e.stopPropagation(); void togglePip(); }}
        >
          {@html ICONS.pip}
        </button>
      {/if}
      <button
        class="video-player-btn video-player-fs-btn"
        type="button"
        aria-label={fullscreen ? t('video_player.exit_fullscreen') : t('video_player.fullscreen')}
        onclick={(e) => { e.stopPropagation(); toggleFullscreen(); }}
      >
        {@html fullscreen ? ICONS.fullscreenExit : ICONS.fullscreen}
      </button>
    </div>
  </div>

  <div bind:this={cueHost} class="video-player-cue-host"></div>
</div>
