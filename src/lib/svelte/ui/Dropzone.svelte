<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: props and handlers are wired in markup below
import type { Snippet } from 'svelte';
import { type FileRejection, type FileValidator, validateDropFiles } from '../../upload/dropzone.ts';

interface Props {
  /** `<input accept>` syntax; also drives drag-time reject detection (MIME tokens only — names are unreadable mid-drag). */
  accept?: string;
  multiple?: boolean;
  /** Per-batch file cap (0 = unlimited), offset by currentCount. */
  maxFiles?: number;
  /** Files the caller already holds; counts against maxFiles. */
  currentCount?: number;
  maxSize?: number;
  minSize?: number;
  validator?: FileValidator;
  disabled?: boolean;
  /** Root click/Enter/Space opens the file dialog. Set false for drag/paste-only areas inside interactive surfaces. */
  clickable?: boolean;
  noPaste?: boolean;
  noDrag?: boolean;
  isDragActive?: boolean;
  isDragReject?: boolean;
  /** Rejections from the most recent drop/pick, for caller-rendered error lists. */
  fileRejections?: FileRejection[];
  onDropAccepted?: (files: File[]) => void;
  onDropRejected?: (rejections: FileRejection[]) => void;
  onDrop?: (acceptedFiles: File[], rejections: FileRejection[]) => void;
  ariaLabel?: string;
  class?: string;
  children: Snippet;
}

let {
  accept,
  multiple = true,
  maxFiles = 0,
  currentCount = 0,
  maxSize,
  minSize,
  validator,
  disabled = false,
  clickable = true,
  noPaste = false,
  noDrag = false,
  isDragActive = $bindable(false),
  isDragReject = $bindable(false),
  fileRejections = $bindable([]),
  onDropAccepted,
  onDropRejected,
  onDrop,
  ariaLabel,
  class: className = '',
  children,
}: Props = $props();

let rootEl = $state<HTMLDivElement>();
let inputEl = $state<HTMLInputElement>();
let dragCounter = 0;
let runId = 0;

/** Open the native file dialog. Exported for bind:this callers (toolbar buttons). */
export function open(): void {
  if (disabled) return;
  inputEl?.click();
}

async function processFiles(files: File[]): Promise<void> {
  if (disabled || files.length === 0) return;
  const myRun = ++runId;
  const { acceptedFiles, fileRejections: rejections } = await validateDropFiles(files, {
    accept,
    maxSize,
    minSize,
    maxFiles,
    multiple,
    currentCount,
    validator,
  });
  // A newer drop/pick supersedes this run; stale async validation must not commit.
  if (myRun !== runId) return;
  fileRejections = rejections;
  if (acceptedFiles.length > 0) onDropAccepted?.(acceptedFiles);
  if (rejections.length > 0) onDropRejected?.(rejections);
  onDrop?.(acceptedFiles, rejections);
}

function dragHasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

/** Mid-drag reject detection can only use MIME types (file names are hidden until drop). */
function dragLooksRejected(event: DragEvent): boolean {
  if (!accept) return false;
  const mimeTokens = accept
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token && !token.startsWith('.'));
  if (mimeTokens.length === 0) return false;
  const types = Array.from(event.dataTransfer?.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => item.type.toLowerCase());
  if (types.length === 0) return false;
  return types.some(
    (type) =>
      !mimeTokens.some((token) => (token.endsWith('/*') ? type.startsWith(token.slice(0, -1)) : type === token)),
  );
}

function onDragEnter(event: DragEvent): void {
  if (disabled || noDrag || !dragHasFiles(event)) return;
  dragCounter += 1;
  isDragActive = true;
  isDragReject = dragLooksRejected(event);
}

function onDragOver(event: DragEvent): void {
  if (disabled || noDrag) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = isDragReject ? 'none' : 'copy';
}

function onDragLeave(event: DragEvent): void {
  if (disabled || noDrag) return;
  dragCounter -= 1;
  if (dragCounter <= 0) {
    dragCounter = 0;
    isDragActive = false;
    isDragReject = false;
  }
}

function handleDrop(event: DragEvent): void {
  if (disabled || noDrag) return;
  event.preventDefault();
  dragCounter = 0;
  isDragActive = false;
  isDragReject = false;
  const files = Array.from(event.dataTransfer?.files ?? []);
  void processFiles(files);
}

function onPaste(event: ClipboardEvent): void {
  if (disabled || noPaste) return;
  const files = Array.from(event.clipboardData?.files ?? []);
  if (files.length === 0) return;
  event.preventDefault();
  void processFiles(files);
}

function onRootClick(event: MouseEvent): void {
  if (!clickable || disabled) return;
  // Inner controls (buttons, links, the hidden input itself) keep their own behaviour.
  if ((event.target as HTMLElement).closest('button, a, input, textarea, select, [data-dropzone-no-open]')) {
    return;
  }
  open();
}

function onRootKeydown(event: KeyboardEvent): void {
  if (!clickable || disabled) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    open();
  }
}

function onInputChange(event: Event): void {
  const input = event.currentTarget as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  // Reset so picking the same file twice still fires change.
  input.value = '';
  void processFiles(files);
}

// Dropping a file anywhere else must not navigate the tab away to the file.
$effect(() => {
  const prevent = (event: DragEvent) => {
    if (rootEl?.contains(event.target as Node) && event.defaultPrevented) return;
    event.preventDefault();
  };
  const preventOver = (event: DragEvent) => {
    event.preventDefault();
  };
  document.addEventListener('dragover', preventOver);
  document.addEventListener('drop', prevent);
  return () => {
    document.removeEventListener('dragover', preventOver);
    document.removeEventListener('drop', prevent);
  };
});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions: clickable mode puts role=button + keyboard handling on the root; non-clickable mode is a plain drag area -->
<div
  bind:this={rootEl}
  class={`fx-dropzone ${className}`.trim()}
  class:fx-dropzone--active={isDragActive && !isDragReject}
  class:fx-dropzone--reject={isDragActive && isDragReject}
  role={clickable ? 'button' : undefined}
  tabindex={clickable && !disabled ? 0 : undefined}
  aria-label={clickable ? ariaLabel : undefined}
  aria-disabled={clickable && disabled ? true : undefined}
  ondragover={onDragOver}
  ondragenter={onDragEnter}
  ondragleave={onDragLeave}
  ondrop={handleDrop}
  onpaste={onPaste}
  onclick={onRootClick}
  onkeydown={onRootKeydown}
>
  {@render children()}
  <input
    bind:this={inputEl}
    class="fx-dropzone__input"
    type="file"
    {accept}
    {multiple}
    {disabled}
    tabindex="-1"
    aria-hidden="true"
    onchange={onInputChange}
  />
</div>

<style>
  .fx-dropzone {
    position: relative;
  }

  .fx-dropzone--active {
    outline: 2px dashed var(--accent);
    outline-offset: -2px;
  }

  .fx-dropzone--reject {
    outline: 2px dashed var(--danger);
    outline-offset: -2px;
  }

  .fx-dropzone__input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }
</style>
