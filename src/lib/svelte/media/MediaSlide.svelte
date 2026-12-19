<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
// biome-ignore-all lint/correctness/noUnusedImports: Svelte markup reads these
import { onDestroy } from 'svelte';
import type { MediaCue } from '../../../../shared/post-cues.ts';
import { attachDocumentViewer } from '../../../components/DocumentViewer.js';
import { type MediaCueOverlay, mountMediaCueOverlay } from '../../../components/MediaCues.js';
import { mountVideoComments, type VideoCommentsHandle } from '../../../components/VideoComments.js';
import { t } from '../../../lib/i18n.ts';
import { isAbsoluteMediaUrl, mediaBaseName } from '../../../lib/media/attachments.ts';
import { openImageLightbox } from '../../../lib/media/image-lightbox.ts';
import { nativeApiHref } from '../../../lib/native-api.ts';
import { isDataSaverEnabled } from '../../../lib/settings.js';
import AudioPlayer from '../AudioPlayer.svelte';
import ImagePreview from '../ImagePreview.svelte';
import VideoPlayer from '../VideoPlayer.svelte';
import DataSaverPlaceholder from './DataSaverPlaceholder.svelte';

interface Props {
  kind: 'image' | 'audio' | 'video' | 'document';
  postId: string;
  /** Direct URL (attachments / remote ActivityPub media). */
  src?: string;
  /** R2 key for the media proxy routes. */
  gifKey?: string;
  isThumbnail?: boolean;
  ratio?: '16:9';
  fit?: string;
  cues?: MediaCue[];
  gallery?: string[];
  galleryIndex?: number;
}

let { kind, postId, src, gifKey, isThumbnail, ratio, fit, cues, gallery, galleryIndex }: Props = $props();

const remote = $derived(isAbsoluteMediaUrl(src ?? gifKey ?? ''));
const dataSaver = typeof window !== 'undefined' && isDataSaverEnabled();
let confirmed = $state(false);

let mediaUrl = $derived(
  src ??
    (kind === 'image'
      ? nativeApiHref(isThumbnail ? `/api/thumbnail/${postId}` : `/api/images/${gifKey}`)
      : nativeApiHref(`/api/${kind}/${gifKey}`)),
);
let gated = $derived(dataSaver && !confirmed && (kind === 'video' || !src));

const cueOverlay: MediaCueOverlay | null = kind === 'audio' ? mountMediaCueOverlay(cues) : null;
onDestroy(() => cueOverlay?.destroy());

// The video overlay (author cues + viewer comments + composer) is mounted only
// once the data-saver placeholder is confirmed: it fetches comments on mount.
let cueHostElement = $state<HTMLElement | null>(null);
let videoComments: VideoCommentsHandle | null = null;

$effect(() => {
  if (kind !== 'video' || gated) return;
  const handle = mountVideoComments({
    postId,
    attachmentKey: gifKey ?? src ?? '',
    authorCues: cues ?? [],
  });
  videoComments = handle;
  cueHostElement = handle.element;
  return () => {
    handle.destroy();
    videoComments = null;
    cueHostElement = null;
  };
});

function documentHost(
  node: HTMLElement,
  options: { r2Key: string },
): { update: (next: { r2Key: string }) => void; destroy: () => void } {
  let current = options;
  let handle = attachDocumentViewer(node, current);
  return {
    update(next) {
      if (next.r2Key === current.r2Key) return;
      handle.destroy();
      current = next;
      handle = attachDocumentViewer(node, next);
    },
    destroy: () => handle.destroy(),
  };
}

function openOverlay(): void {
  openImageLightbox(mediaUrl, postId, gallery, galleryIndex ?? 0);
}

function onCueTime(time: number, rate = 1): void {
  cueOverlay?.update(time, rate);
  videoComments?.update(time, rate);
}
</script>

{#if kind === 'image'}
  {#if gated}
    <div class="image-preview">
      <DataSaverPlaceholder label={t('media.data_saver_load_image')} onLoad={() => (confirmed = true)} />
    </div>
  {:else}
    <ImagePreview
      imageUrl={mediaUrl}
      baseImageUrl={mediaUrl}
      {postId}
      alt={t('image_preview.post_preview', { id: postId })}
      {ratio}
      {fit}
      {isThumbnail}
      simple={!!src}
      onOpenOverlay={openOverlay}
    />
  {/if}
{:else if kind === 'audio'}
  {#if gated}
    <DataSaverPlaceholder
      label={t('media.data_saver_load_audio')}
      extraClass="audio-player"
      onLoad={() => (confirmed = true)}
    />
  {:else}
    <AudioPlayer audioUrl={mediaUrl} cueElement={cueOverlay?.element ?? null} onCueTime={onCueTime} />
  {/if}
{:else if kind === 'video'}
  {#if gated}
    <DataSaverPlaceholder
      label={t('media.data_saver_load_video')}
      extraClass="video-player"
      onLoad={() => (confirmed = true)}
    />
  {:else}
    <VideoPlayer
      videoUrl={mediaUrl}
      cueElement={cueHostElement}
      onCueTime={onCueTime}
      positionKey={`${postId}:${gifKey ?? mediaUrl}`}
      commentsAction={commentsAction}
    />
  {/if}
{:else if kind === 'document'}
  {#if !remote && (gifKey ?? '').toLowerCase().endsWith('.pdf')}
    <div use:documentHost={{ r2Key: gifKey ?? '' }}></div>
  {:else}
    <a
      class="file-preview-doc-chip"
      href={mediaUrl}
      target={remote ? '_blank' : undefined}
      rel={remote ? 'noopener noreferrer' : undefined}
      download={remote ? undefined : true}
    >
      ▤ {mediaBaseName(gifKey ?? mediaUrl)} · {t(
        remote ? 'composer.preview_open_document' : 'composer.download_file',
      )}
    </a>
  {/if}
{/if}

{#snippet commentsAction()}
  <button
    class="video-player-btn video-player-comment-btn"
    type="button"
    aria-label={t('media_comments.comment')}
    onclick={(e) => {
      e.stopPropagation();
      videoComments?.open();
    }}
  >
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  </button>
{/snippet}
