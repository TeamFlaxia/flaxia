// Bridge for the video comment overlay. The overlay owns both the cue layer
// and the composer, and is mounted into the player's cue host so it stays
// visible in fullscreen.
import { mount, unmount } from 'svelte';
import type { MediaCue } from '../../shared/post-cues.ts';
import VideoCommentsView from '../lib/svelte/media/VideoComments.svelte';

export interface VideoCommentsHandle {
  readonly element: HTMLElement;
  update(currentTimeSeconds: number, playbackRate?: number): void;
  open(): void;
  destroy(): void;
}

interface VideoCommentsInstance {
  update: (currentTimeSeconds: number, playbackRate?: number) => void;
  open: () => void;
}

export function mountVideoComments(props: {
  postId: string;
  attachmentKey: string;
  authorCues?: MediaCue[];
}): VideoCommentsHandle {
  const target = document.createElement('div');
  const instance = mount(VideoCommentsView, { target, props }) as unknown as VideoCommentsInstance;
  const element = target.firstElementChild;
  const root = element instanceof HTMLElement ? element : target;

  return {
    element: root,
    update: (currentTimeSeconds, playbackRate) => instance.update(currentTimeSeconds, playbackRate),
    open: () => instance.open(),
    destroy() {
      unmount(instance as never);
      root.remove();
    },
  };
}
