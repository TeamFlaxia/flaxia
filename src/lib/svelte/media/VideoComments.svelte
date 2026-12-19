<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
// biome-ignore-all lint/correctness/noUnusedImports: Svelte markup reads these
import { onMount, tick } from 'svelte';
import {
  MAX_VIDEO_COMMENT_LENGTH,
  MEDIA_ANCHOR_COLORS,
  MEDIA_ANCHOR_POSITIONS,
  type MediaAnchor,
  type MediaAnchorColor,
  type MediaAnchorPosition,
} from '../../../../shared/media-anchors.ts';
import type { MediaCue, MediaCueKind } from '../../../../shared/post-cues.ts';
import type { Post } from '../../../../shared/types/post.ts';
import { t } from '../../i18n.ts';
import ReplyComposer from '../ReplyComposer.svelte';
import MediaCues from './MediaCues.svelte';

interface Props {
  postId: string;
  /** r2_key of the video this overlay belongs to. */
  attachmentKey: string;
  /** Timed comments the post author wrote into the body. */
  authorCues?: MediaCue[];
}

let { postId, attachmentKey, authorCues = [] }: Props = $props();

interface ViewerComment {
  id: string;
  timeMs: number;
  text: string;
  position: MediaAnchorPosition;
  color: MediaAnchorColor | null;
}

interface MediaCuesHandle {
  update(time: number): void;
  setCues(cues: MediaCue[] | null | undefined): void;
}

const POLL_INTERVAL_MS = 5000;
const PAGE_LIMIT = 500;
const VISIBLE_KEY = 'flaxia_video_comments_visible';

let cuesView = $state<MediaCuesHandle>();
let composer = $state<{ focus(): void }>();
let comments = $state<ViewerComment[]>([]);
let currentTime = $state(0);
let composerOpen = $state(false);
let mediaAnchor = $state<MediaAnchor | null>(null);
let visible = $state(true);

let cursor: string | null = null;
let fetching = false;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let lastPolledTime = -1;
let playbackRate = 1;
let destroyed = false;
/** Set when the post is gone: keep the overlay, stop polling it. */
let stopped = false;
/** Locally appended comments, kept across a full resync until the server sees them. */
const localIds = new Set<string>();

/** Called by the player on every timeupdate (rate 0 while paused). */
export function update(time: number, rate = 1): void {
  currentTime = time;
  playbackRate = rate;
  cuesView?.update(time, rate);
}

/**
 * Poll faster while the video plays faster: comments are delivered in video
 * time and the overlay only shows ones close to the playhead.
 */
function schedulePoll(): void {
  if (destroyed) return;
  const rate = Math.max(playbackRate, 0.25);
  const delay = Math.max(2000, Math.min(10000, POLL_INTERVAL_MS / rate));
  pollTimer = setTimeout(() => {
    pollTimer = null;
    if (!destroyed && !stopped && !document.hidden && currentTime !== lastPolledTime) {
      lastPolledTime = currentTime;
      void fetchComments(false);
    }
    schedulePoll();
  }, delay);
}

/** Opens the normal reply composer, anchored to the current position. */
export async function open(): Promise<void> {
  if (!attachmentKey) return;
  mediaAnchor = {
    attachmentKey,
    timeMs: Math.max(0, Math.round(currentTime * 1000)),
    position: 'danmaku',
    color: null,
  };
  composerOpen = true;
  await tick();
  composer?.focus();
}

function cueFor(comment: ViewerComment): MediaCue {
  return {
    id: `c:${comment.id}`,
    timeMs: comment.timeMs,
    text: comment.text,
    kind: comment.position as MediaCueKind,
    color: comment.color,
  };
}

function authorCueId(cue: MediaCue, index: number): string {
  // Content-stable: an edited cue must not reuse cached rich HTML.
  let hash = 5381;
  for (let i = 0; i < cue.text.length; i++) hash = ((hash << 5) + hash + cue.text.charCodeAt(i)) >>> 0;
  return `a:${index}:${cue.timeMs}:${hash.toString(36)}`;
}

function rebuild(): void {
  const authored = authorCues.map((cue, index) => ({ ...cue, id: cue.id ?? authorCueId(cue, index) }));
  cuesView?.setCues([...authored, ...comments.map(cueFor)].sort((a, b) => a.timeMs - b.timeMs));
}

async function fetchComments(initial: boolean): Promise<void> {
  if (fetching || destroyed) return;
  fetching = true;
  try {
    const params = new URLSearchParams({ key: attachmentKey, limit: String(PAGE_LIMIT) });
    if (!initial && cursor) params.set('after', cursor);
    const response = await fetch(`/api/posts/${encodeURIComponent(postId)}/media-comments?${params.toString()}`, {
      credentials: 'include',
    });
    if (response.status === 404) {
      stopped = true;
      return;
    }
    if (!response.ok) return;
    const data = (await response.json()) as { comments: ViewerComment[]; cursor: string | null };
    if (destroyed) return;
    if (data.cursor) cursor = data.cursor;
    if (initial) {
      // A full resync replaces the list, but a comment submitted while this
      // request was in flight must not vanish.
      const incoming = new Map(data.comments.map((comment) => [comment.id, comment]));
      for (const local of comments) {
        if (localIds.has(local.id) && !incoming.has(local.id)) incoming.set(local.id, local);
      }
      comments = [...incoming.values()];
      for (const id of localIds) if (incoming.has(id)) localIds.delete(id);
    } else {
      if (data.comments.length === 0) return;
      const known = new Set(comments.map((comment) => comment.id));
      comments = [...comments, ...data.comments.filter((comment) => !known.has(comment.id))];
    }
  } catch {
    // A failed poll retries on the next tick; the overlay stays usable.
  } finally {
    fetching = false;
  }
}

function toggleVisible(): void {
  visible = !visible;
  try {
    localStorage.setItem(VISIBLE_KEY, String(visible));
  } catch {}
}

/** A reply created by the composer is a timed comment only if it kept an anchor. */
function handleReplyCreated(reply: Post): void {
  const anchor = reply.media_anchor ?? mediaAnchor;
  composerOpen = false;
  mediaAnchor = null;
  if (!anchor) return;
  if (comments.some((comment) => comment.id === reply.id)) return;
  localIds.add(reply.id);
  comments = [
    ...comments,
    {
      id: reply.id,
      timeMs: anchor.timeMs,
      text: reply.text,
      position: anchor.position as MediaAnchorPosition,
      color: anchor.color as MediaAnchorColor | null,
    },
  ];
}

function setPosition(position: MediaAnchorPosition): void {
  if (mediaAnchor) mediaAnchor = { ...mediaAnchor, position };
}

function setColor(color: MediaAnchorColor): void {
  if (mediaAnchor) mediaAnchor = { ...mediaAnchor, color: color === 'white' ? null : color };
}

function colorClass(option: MediaAnchorColor): string {
  return option === 'white' ? 'video-comments-color--white' : `post-color--${option}`;
}

onMount(() => {
  try {
    visible = localStorage.getItem(VISIBLE_KEY) !== 'false';
  } catch {}
  void fetchComments(true);
  schedulePoll();
  // Hidden tabs throttle timers, so the incremental cursor can miss comments;
  // resync the full page when the tab becomes visible again.
  const onVisibilityChange = () => {
    if (!document.hidden) void fetchComments(true);
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    destroyed = true;
    if (pollTimer) clearTimeout(pollTimer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
});

$effect(() => {
  rebuild();
});
</script>

<div class="video-comments" class:video-comments--hidden={!visible}>
  <MediaCues bind:this={cuesView} />

  {#if composerOpen}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="video-comments-sheet"
      onpointerdown={(e) => e.stopPropagation()}
      onclick={(e) => e.stopPropagation()}
    >
      {#if mediaAnchor}
        <div class="video-comments-options">
          <div class="video-comments-option-group" role="group" aria-label={t('media_comments.position')}>
            {#each MEDIA_ANCHOR_POSITIONS as option}
              <button
                type="button"
                class="video-comments-option"
                class:video-comments-option--active={mediaAnchor.position === option}
                onclick={() => setPosition(option)}
              >{t(`media_comments.position_${option}`)}</button>
            {/each}
          </div>
          <div class="video-comments-option-group" role="group" aria-label={t('media_comments.color')}>
            {#each MEDIA_ANCHOR_COLORS as option}
              <button
                type="button"
                class="video-comments-color {colorClass(option)}"
                class:video-comments-color--active={(mediaAnchor.color ?? 'white') === option}
                aria-label={option}
                aria-pressed={(mediaAnchor.color ?? 'white') === option}
                onclick={() => setColor(option)}
              ></button>
            {/each}
          </div>
        </div>
      {/if}
      <div class="video-comments-sheet-tools">
        <button type="button" class="video-comments-option" onclick={toggleVisible}>
          {visible ? t('media_comments.hide') : t('media_comments.show')}
        </button>
      </div>
      <ReplyComposer
        bind:this={composer}
        {postId}
        sandboxOrigin=""
        maxLength={MAX_VIDEO_COMMENT_LENGTH}
        bind:mediaAnchor
        onReplyCreated={handleReplyCreated}
        onCancel={() => {
          composerOpen = false;
          mediaAnchor = null;
        }}
      />
    </div>
  {/if}
</div>
