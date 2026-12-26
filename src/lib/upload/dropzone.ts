/**
 * Framework-free dropzone validation, modelled on react-dropzone's state
 * contract (accepted/rejected files with machine-readable rejection codes)
 * without its React runtime. The Svelte component in
 * `src/lib/svelte/ui/Dropzone.svelte` owns drag/paste/file-dialog wiring and
 * delegates every accept/reject decision to this module.
 */

export type FileRejectionCode = 'too-many-files' | 'file-too-large' | 'file-too-small' | 'invalid-type';

export interface FileRejection {
  file: File;
  code: FileRejectionCode;
}

export type FileValidator = (file: File) => FileRejectionCode | null | Promise<FileRejectionCode | null>;

export interface DropzoneValidateOptions {
  /** `<input accept>` syntax: comma-separated extensions (`.zip`), wildcards (`image/*`), or exact MIME types. */
  accept?: string;
  maxSize?: number;
  minSize?: number;
  /** Maximum files per drop/selection; 0 means unlimited. */
  maxFiles?: number;
  /** When false, only the first file is accepted (the rest are rejected as too-many-files). */
  multiple?: boolean;
  /** Files already held by the caller; counts against maxFiles. */
  currentCount?: number;
  validator?: FileValidator;
}

export interface DropzoneValidationResult {
  acceptedFiles: File[];
  fileRejections: FileRejection[];
}

/** Does a file match an `accept` string? Empty accept matches everything. */
export function fileMatchesAccept(file: File, accept: string | undefined): boolean {
  if (!accept) return true;
  const tokens = accept
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return tokens.some((token) => {
    if (token.startsWith('.')) return name.endsWith(token);
    if (token.endsWith('/*')) return type.startsWith(token.slice(0, -1));
    return type === token;
  });
}

/**
 * Split dropped/picked files into accepted files and coded rejections.
 * Check order per file: count limit, type, min size, max size, custom validator.
 */
export async function validateDropFiles(
  files: File[],
  options: DropzoneValidateOptions = {},
): Promise<DropzoneValidationResult> {
  const acceptedFiles: File[] = [];
  const fileRejections: FileRejection[] = [];

  const capacity =
    options.multiple === false
      ? 1
      : options.maxFiles && options.maxFiles > 0
        ? Math.max(0, options.maxFiles - (options.currentCount ?? 0))
        : Number.POSITIVE_INFINITY;

  for (const file of files) {
    if (acceptedFiles.length >= capacity) {
      fileRejections.push({ file, code: 'too-many-files' });
      continue;
    }
    if (!fileMatchesAccept(file, options.accept)) {
      fileRejections.push({ file, code: 'invalid-type' });
      continue;
    }
    if (options.minSize !== undefined && file.size < options.minSize) {
      fileRejections.push({ file, code: 'file-too-small' });
      continue;
    }
    if (options.maxSize !== undefined && file.size > options.maxSize) {
      fileRejections.push({ file, code: 'file-too-large' });
      continue;
    }
    if (options.validator) {
      const code = await options.validator(file);
      if (code) {
        fileRejections.push({ file, code });
        continue;
      }
    }
    acceptedFiles.push(file);
  }

  return { acceptedFiles, fileRejections };
}
