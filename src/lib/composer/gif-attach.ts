// Pure, DOM-free helpers for Discord-style GIF/image attachment in the post
// and reply composers. Keeping these free of DOM globals lets both Svelte
// components share the same rules and makes them unit-testable in Node.

/** File-picker `accept` value for the direct GIF buttons. */
export const GIF_ACCEPT = '.gif,image/gif';

export interface AttachableFileLike {
  readonly type?: string;
  readonly name?: string;
}

/** True for GIFs by MIME type or by `.gif` extension (case-insensitive). */
export function isGifFile(file: AttachableFileLike): boolean {
  const type = (file.type ?? '').toLowerCase();
  if (type === 'image/gif') return true;
  return (file.name ?? '').toLowerCase().endsWith('.gif');
}

/** True for any image file, including extension-only GIFs with no MIME type. */
export function isImageFile(file: AttachableFileLike): boolean {
  const type = (file.type ?? '').toLowerCase();
  return type.startsWith('image/') || isGifFile(file);
}

export interface ClipboardItemLike {
  readonly kind?: string;
  getAsFile?: () => File | null;
}

export interface ClipboardDataLike {
  readonly files?: ArrayLike<File> | null;
  readonly items?: ArrayLike<ClipboardItemLike> | null;
}

function fileKey(file: File): string {
  return [file.name ?? '', file.type ?? '', file.size ?? 0, file.lastModified ?? 0].join('\u0000');
}

/**
 * Collect image files from a clipboard payload (pasted screenshots or copied
 * GIFs). Looks at both `files` and `items`, ignores missing/non-file entries
 * and deduplicates the same file showing up in both lists. Returns an empty
 * array for text-only clipboards so the browser's normal paste still runs.
 */
export function extractPastedImageFiles(clipboardData: ClipboardDataLike | null | undefined): File[] {
  if (!clipboardData) return [];
  const result: File[] = [];
  const seen = new Set<string>();
  const consider = (file: File | null | undefined): void => {
    if (!file || !isImageFile(file)) return;
    const key = fileKey(file);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(file);
  };
  const files = clipboardData.files;
  if (files) {
    for (let i = 0; i < files.length; i++) consider(files[i]);
  }
  const items = clipboardData.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || item.kind !== 'file' || typeof item.getAsFile !== 'function') continue;
      consider(item.getAsFile());
    }
  }
  return result;
}
