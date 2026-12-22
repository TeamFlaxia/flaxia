/**
 * Upload transport shared by the composer, replies and the game uploader.
 *
 * Small files go up in one PUT (the historical path). Files above the
 * single-request ceiling are split into 16 MB parts because Cloudflare caps
 * request bodies at 100 MB on Free/Pro zones and a Worker cannot buffer a
 * 128 MB body. Finalization streams the parts into the destination object.
 *
 * Failures are returned with their cause (HTTP status, server error code and
 * message) instead of a bare `false` so callers can tell the user what went
 * wrong. `describeUploadFailure` turns one into a localized sentence.
 */

import {
  requiresChunkedUpload,
  SINGLE_REQUEST_UPLOAD_MAX_BYTES,
  UPLOAD_CHUNK_BYTES,
} from '../../shared/upload-limits.ts';
import { t } from './i18n.ts';

const PART_ATTEMPTS = 3;

/** Why an upload did not succeed. */
export interface UploadFailure {
  ok: false;
  /** HTTP status when the server answered; absent for network errors. */
  status?: number;
  /** Machine-readable code from the server body (`{ error, code }`), when sent. */
  code?: string;
  /** Server-provided or transport-provided detail (not localized). */
  message: string;
}

export type UploadResult = { ok: true } | UploadFailure;

function networkFailure(error: unknown): UploadFailure {
  return {
    ok: false,
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Read the error detail out of a failed response. The body is read once as
 * text and only then parsed: calling json() first and text() after a parse
 * failure loses the detail because the body is already consumed.
 */
async function readFailure(response: Response): Promise<UploadFailure> {
  let message = '';
  let code: string | undefined;
  try {
    const text = await response.text();
    if (text) {
      try {
        const body = JSON.parse(text) as { error?: string; code?: string };
        message = body?.error ?? text;
        code = body?.code;
      } catch {
        message = text;
      }
    }
  } catch {
    // Body unreadable (stream already consumed or aborted): keep the status.
  }
  return {
    ok: false,
    status: response.status,
    code,
    message: message.trim().slice(0, 200) || `HTTP ${response.status}`,
  };
}

function contentTypeFor(file: File, fallback: string): string {
  return file.type || fallback || 'application/octet-stream';
}

async function putOnce(url: string, body: BodyInit | null, contentType?: string): Promise<Response> {
  return fetch(url, {
    method: 'PUT',
    body,
    credentials: 'include',
    ...(contentType ? { headers: { 'Content-Type': contentType } } : {}),
  });
}

/**
 * PUT with bounded retries. 4xx answers are final (retrying cannot help);
 * network errors and 5xx are retried. The body is always a File/Blob or null,
 * so it can be re-sent.
 */
async function putWithRetry(url: string, body: BodyInit | null, contentType?: string): Promise<UploadResult> {
  let failure: UploadFailure | undefined;
  for (let attempt = 0; attempt < PART_ATTEMPTS; attempt += 1) {
    try {
      const response = await putOnce(url, body, contentType);
      if (response.ok) return { ok: true };
      failure = await readFailure(response);
      if (response.status >= 400 && response.status < 500) return failure;
    } catch (error) {
      failure = networkFailure(error);
    }
  }
  return failure ?? networkFailure(new Error('Upload failed'));
}

async function uploadInParts(file: File, uploadUrl: string, contentType: string): Promise<UploadResult> {
  const parts = Math.ceil(file.size / UPLOAD_CHUNK_BYTES);
  const uploadId = crypto.randomUUID();
  const separator = uploadUrl.includes('?') ? '&' : '?';

  for (let part = 1; part <= parts; part += 1) {
    const start = (part - 1) * UPLOAD_CHUNK_BYTES;
    const chunk = file.slice(start, Math.min(start + UPLOAD_CHUNK_BYTES, file.size));
    const url = `${uploadUrl}${separator}uploadId=${encodeURIComponent(uploadId)}&part=${part}&parts=${parts}`;
    const result = await putWithRetry(url, chunk, contentType);
    if (!result.ok) return result;
  }

  const finalizeUrl = `${uploadUrl}${separator}uploadId=${encodeURIComponent(uploadId)}&parts=${parts}&finalize=1`;
  return putWithRetry(finalizeUrl, null);
}

/**
 * Upload one file to a prepared `/api/upload/...` URL. Retries network errors
 * and 5xx internally; the returned failure keeps the last real cause.
 */
export async function uploadFileBody(file: File, uploadUrl: string, fallbackContentType = ''): Promise<UploadResult> {
  const contentType = contentTypeFor(file, fallbackContentType);
  try {
    if (requiresChunkedUpload(file.size)) {
      return await uploadInParts(file, uploadUrl, contentType);
    }
    return await putWithRetry(uploadUrl, file, contentType);
  } catch (error) {
    return networkFailure(error);
  }
}

/**
 * Localized, user-facing explanation of an upload failure. Known server
 * codes map to translated copy; anything else keeps the server detail so the
 * cause is never hidden behind a generic "upload failed".
 */
export function describeUploadFailure(failure: UploadFailure): string {
  if (failure.status === 401) return t('auth.error_session_expired');
  if (failure.status === 429) return t('composer.error_rate_limited');
  switch (failure.code) {
    case 'file_too_large':
    case 'chunked_upload_required':
      return t('composer.error_file_too_large');
    case 'file_blocked':
      return t('composer.error_file_blocked');
  }
  if (failure.status === undefined) return t('composer.error_upload_network');
  const generic = failure.message === `HTTP ${failure.status}`;
  return generic ? t('composer.error_upload_failed') : `${t('composer.error_upload_failed')}: ${failure.message}`;
}

export { SINGLE_REQUEST_UPLOAD_MAX_BYTES, UPLOAD_CHUNK_BYTES };
