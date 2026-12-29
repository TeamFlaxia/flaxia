<script lang="ts">
import { mount, onDestroy, onMount, unmount } from 'svelte';
import type { Post, QuotedPost } from '../../../shared/types/post.ts';
import { t } from '../i18n.ts';
import { closeWithAnimation } from '../modal-overlay.ts';
import { getModalCount, registerModal } from '../modal-state.ts';
import { iconHtml } from '../post/icon-html.ts';
import type { Draft } from './ComposerDraftsPanel.svelte';
import ComposerDraftsPanel from './ComposerDraftsPanel.svelte';
import PostComposer from './PostComposer.svelte';

interface CurrentUser {
  username: string;
  display_name?: string;
  avatar_key?: string;
  badge_type?: string | null;
  id?: string;
}

interface ComposerApi {
  focus: () => void;
  setText: (value: string) => void;
  getSavedDrafts: () => Draft[];
  deleteDraftPublic: (id: string) => void;
  saveDraftPublic: () => void;
  deleteAllDraftsPublic: () => void;
}

let {
  currentUser = null,
  quotedPost = null,
  initialText = '',
  onPostCreated,
  onClose,
}: {
  currentUser?: CurrentUser | null;
  quotedPost?: QuotedPost | null;
  initialText?: string;
  onPostCreated: (post: Post) => void;
  onClose: () => void;
} = $props();

let composerHost: HTMLDivElement;
let overlayEl: HTMLDivElement;
let composer: ComposerApi | null = null;
let drafts = $state<Draft[]>([]);
let closed = false;
let previouslyFocused: HTMLElement | null = null;
let unregister: (() => void) | null = null;
// Only a pointer gesture that both starts and ends on the backdrop closes the
// composer. A drag inside the dialog that happens to release over the backdrop
// (for example selecting text) must not count as a backdrop click.
let backdropPointerDown = false;

function onBackdropPointerDown(event: PointerEvent): void {
  backdropPointerDown = event.target === event.currentTarget;
}

function onBackdropClick(event: MouseEvent): void {
  const fromBackdrop = backdropPointerDown && event.target === event.currentTarget;
  backdropPointerDown = false;
  if (!fromBackdrop) return;
  close();
}

function refreshDrafts(): void {
  drafts = composer?.getSavedDrafts() ?? [];
}

function close(): void {
  if (closed) return;
  closed = true;
  // Let the overlay exit play before the parent unmounts the composer.
  closeWithAnimation(overlayEl, () => {
    onClose();
    if (previouslyFocused?.isConnected) previouslyFocused.focus({ preventScroll: true });
    previouslyFocused = null;
  });
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  // A confirm dialog (or any stacked modal) owns Escape while it is on top.
  if (getModalCount() > 1) return;
  event.preventDefault();
  close();
}

onMount(() => {
  previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  unregister = registerModal();
  composer = mount(PostComposer, {
    target: composerHost,
    props: {
      currentUser: currentUser ?? undefined,
      quotedPost,
      initialText,
      onPostCreated: (post: Post) => onPostCreated(post),
      onDraftSaved: refreshDrafts,
    },
  }) as unknown as ComposerApi;
  refreshDrafts();
  composer.focus();
  document.addEventListener('keydown', onKeyDown);
});

onDestroy(() => {
  document.removeEventListener('keydown', onKeyDown);
  if (composer) {
    unmount(composer as never);
    composer = null;
  }
  unregister?.();
  unregister = null;
  if (previouslyFocused?.isConnected) previouslyFocused.focus({ preventScroll: true });
  previouslyFocused = null;
});
</script>

<div
  class="post-modal-overlay"
  bind:this={overlayEl}
  role="presentation"
  onpointerdown={onBackdropPointerDown}
  onpointercancel={() => {
    backdropPointerDown = false;
  }}
  onclick={onBackdropClick}
>
  <div class="post-modal-dialog" role="dialog" aria-modal="true" aria-label={t('composer.post_button')}>
    <button type="button" class="post-modal-close" aria-label={t('common.cancel')} onclick={close}>
      {@html iconHtml('close', 16)}
    </button>
    <div bind:this={composerHost}></div>
    <ComposerDraftsPanel
      {drafts}
      onSave={() => {
        composer?.saveDraftPublic();
        refreshDrafts();
      }}
      onLoad={(draft) => {
        composer?.setText(draft.text);
        composer?.focus();
      }}
      onDelete={(id) => {
        composer?.deleteDraftPublic(id);
        refreshDrafts();
      }}
      onDeleteAll={() => {
        composer?.deleteAllDraftsPublic();
        refreshDrafts();
      }}
    />
  </div>
</div>
