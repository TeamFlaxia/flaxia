<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
// biome-ignore-all lint/correctness/noUnusedImports: Svelte markup reads these
import { onMount } from 'svelte';
import {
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
let comments = $state<ViewerComment[]>([]);
let currentTime = $state(0);
let composerOpen = $state(false);
let mediaAnchor = $state<MediaAnchor | null>(null);
let visible = $state(true);

let cursor: string | null = null;
let fetching = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let lastPolledTime = -1;
let destroyed = false;

/** Called by the player on every timeupdate. */
export function update(time: number): void {
  currentTime = time;
  cuesView?.update(time);
}

/** Opens the normal reply composer, anchored to the current position. */
export function open(): void {
  if (!attachmentKey) return;
  mediaAnchor = {
    attachmentKey,
    timeMs: Math.max(0, Math.round(currentTime * 1000)),
    position: 'danmaku',
    color: null,
  };
  composerOpen = true;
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

function rebuild(): void {
  const authored = authorCues.map((cue, index) => ({ ...cue, id: cue.id ?? `a:${index}:${cue.timeMs}` }));
  cuesView?.setCues([...authored, ...comments.map(cueFor)].sort((a, b) => a.timeMs - b.timeMs));
}

async function fetchComments(initial: boolean): Promise<void> {
  if (fetching || destroyed) return;
  fetching = true;
  try {
    const params = new URLSearchParams({ key: attachmentKey, limit: String(PAGE_LIMIT) });
    if (!initial && cursor) params.set('after', cursor);
    const response = await fetch(
      `/api/posts/${encodeURIComponent(postId)}/media-comments?${params.toString()}`,
      { credentials: 'include' },
    );
    if (!response.ok) return;
    const data = (await response.json()) as { comments: ViewerComment[]; cursor: string | null };
    if (destroyed) return;
    if (data.cursor) cursor = data.cursor;
    if (data.comments.length === 0) return;
    if (initial) {
      comments = data.comments;
    } else {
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

/** A reply created by the composer is already a timed comment. */
function handleReplyCreated(reply: Post): void {
  const anchor = reply.media_anchor;
  comments = [
    ...comments,
    {
      id: reply.id,
      timeMs: anchor?.timeMs ?? mediaAnchor?.timeMs ?? 0,
      text: reply.text,
      position: (anchor?.position ?? mediaAnchor?.position ?? 'danmaku') as MediaAnchorPosition,
      color: (anchor?.color ?? mediaAnchor?.color ?? null) as MediaAnchorColor | null,
    },
  ];
  composerOpen = false;
  mediaAnchor = null;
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
  pollTimer = setInterval(() => {
    if (destroyed || document.hidden) return;
    // Only poll while the clock advances (playing): a paused video has no new
    // cues to show and would just burn requests.
    if (currentTime === lastPolledTime) return;
    lastPolledTime = currentTime;
    void fetchComments(false);
  }, POLL_INTERVAL_MS);
  return () => {
    destroyed = true;
    if (pollTimer) clearInterval(pollTimer);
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
          <button type="button" class="video-comments-option" onclick={toggleVisible}>
            {visible ? t('media_comments.hide') : t('media_comments.show')}
          </button>
        </div>
      {/if}
      <ReplyComposer
        {postId}
        sandboxOrigin=""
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
