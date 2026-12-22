import { defaultAudioEditState, encodeAudioFile } from '../editor/audio-editor.ts';
import { tightenVideoPlan } from '../editor/render-preset.ts';
import { defaultVideoEditState, encodeVideoFile, probeVideo } from '../editor/video-editor.ts';

/** Duration probe for the audio plan; 1s keeps a failed probe from blocking the encode. */
function probeAudioDuration(file: File): Promise<number> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve) => {
    const audio = document.createElement('audio');
    const cleanup = () => {
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(url);
    };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 1;
      cleanup();
      resolve(duration);
    };
    audio.onerror = () => {
      cleanup();
      resolve(1);
    };
    audio.src = url;
  });
}

/**
 * Re-encode an over-limit video/audio file so it fits `targetBytes`.
 *
 * The bitrate/resolution ladder lives in the editor render plan (see
 * render-preset.ts): video gives up bitrate first, then steps down resolution,
 * and one tighten retry runs when the first encode overshoots. Audio spends the
 * budget on bitrate only.
 */
export async function shrinkMediaToFit(
  file: File,
  targetBytes: number,
  onProgress?: (ratio: number) => void,
): Promise<File> {
  if (file.type.startsWith('video/')) {
    const meta = await probeVideo(file);
    return encodeVideoFile(file, meta, defaultVideoEditState(meta), {
      targetBytes,
      onProgress,
      tighten: tightenVideoPlan,
      multithreaded: false,
    });
  }
  if (file.type.startsWith('audio/')) {
    const duration = await probeAudioDuration(file);
    return encodeAudioFile(file, defaultAudioEditState(duration), {
      targetBytes,
      onProgress,
      multithreaded: false,
    });
  }
  throw new Error('unsupported media type');
}
