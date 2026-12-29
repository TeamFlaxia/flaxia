// Post submission pipeline extracted from the legacy DOM controller so the
// Svelte composer can reuse the exact request/response handling.
import { attachmentMimeType, getMimeType } from '../../../shared/file-extensions.ts';
import type { Post, PostVisibility } from '../../../shared/types/post.ts';
import { responseErrorMessage } from '../http-error.ts';
import { t } from '../i18n.ts';
import { describeUploadFailure, uploadFileBody } from '../upload.ts';
import type { PollData } from './logic.ts';

interface PreparedUpload {
  key: string;
  uploadUrl: string;
  kind: string;
}

interface PreparedPollImage {
  key: string;
  uploadUrl: string;
}

interface PrepareResult {
  postId: string;
  upload?: PreparedUpload;
  uploads?: PreparedUpload[];
  pollImage?: PreparedPollImage;
}

interface PreparePollImagePayload {
  filename: string;
  contentType: string;
}

function getMime(name: string): string {
  return attachmentMimeType(name) || 'application/octet-stream';
}

function pollImagePayload(file: File | null): PreparePollImagePayload | undefined {
  if (!file) return undefined;
  return { filename: file.name, contentType: file.type || getMime(file.name) };
}

function extractPollImage(
  result: { pollImageKey?: string; pollImageUploadUrl?: string },
  file: File | null,
): PreparedPollImage | undefined {
  if (!file) return undefined;
  if (!result.pollImageKey || !result.pollImageUploadUrl) throw new Error('Invalid prepare response');
  return { key: result.pollImageKey, uploadUrl: result.pollImageUploadUrl };
}

function requirePollImage(slot: PreparedPollImage | undefined): PreparedPollImage {
  if (!slot) throw new Error('Invalid prepare response');
  return slot;
}

async function preparePost(selectedFile: File, pollImage: File | null): Promise<PrepareResult> {
  const contentType = selectedFile.type || getMimeType(selectedFile.name);
  const payload: Record<string, unknown> = { filename: selectedFile.name, contentType };
  const pollImageField = pollImagePayload(pollImage);
  if (pollImageField) payload.pollImage = pollImageField;
  const response = await fetch('/api/posts/prepare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(await responseErrorMessage(response, 'Failed to prepare post'));
  const result = (await response.json()) as {
    postId: string;
    uploadUrl?: string;
    gifKey?: string;
    zipKey?: string;
    zipUploadUrl?: string;
    swfKey?: string;
    swfUploadUrl?: string;
    gifUploadUrl?: string;
    pollImageKey?: string;
    pollImageUploadUrl?: string;
  };
  if (!result.postId) throw new Error('Invalid prepare response');
  const upload: PreparedUpload =
    result.zipKey && result.zipUploadUrl
      ? { key: result.zipKey, uploadUrl: result.zipUploadUrl, kind: 'zip' }
      : result.swfKey && result.swfUploadUrl
        ? { key: result.swfKey, uploadUrl: result.swfUploadUrl, kind: 'swf' }
        : { key: result.gifKey ?? '', uploadUrl: result.gifUploadUrl ?? '', kind: 'gif' };
  return { postId: result.postId, upload, pollImage: extractPollImage(result, pollImage) };
}

async function prepareAttachments(
  files: File[],
  pollImage: File | null,
): Promise<PrepareResult & { uploads: PreparedUpload[] }> {
  const payload: Record<string, unknown> = {
    files: files.map((file) => ({ filename: file.name, contentType: file.type || getMime(file.name) })),
  };
  const pollImageField = pollImagePayload(pollImage);
  if (pollImageField) payload.pollImage = pollImageField;
  const response = await fetch('/api/posts/prepare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(await responseErrorMessage(response, 'Failed to prepare post'));
  const result = (await response.json()) as {
    postId: string;
    uploads: PreparedUpload[];
    pollImageKey?: string;
    pollImageUploadUrl?: string;
  };
  if (!result.postId || !Array.isArray(result.uploads)) throw new Error('Invalid prepare response');
  return { postId: result.postId, uploads: result.uploads, pollImage: extractPollImage(result, pollImage) };
}

async function preparePollImageOnly(pollImage: File): Promise<PrepareResult> {
  const response = await fetch('/api/posts/prepare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ pollImage: pollImagePayload(pollImage) }),
  });
  if (!response.ok) throw new Error(await responseErrorMessage(response, 'Failed to prepare post'));
  const result = (await response.json()) as {
    postId: string;
    pollImageKey?: string;
    pollImageUploadUrl?: string;
  };
  if (!result.postId) throw new Error('Invalid prepare response');
  return { postId: result.postId, pollImage: extractPollImage(result, pollImage) };
}

async function uploadFile(file: File, uploadUrl: string): Promise<void> {
  const result = await uploadFileBody(file, uploadUrl, file.type || getMime(file.name));
  if (!result.ok) throw new Error(describeUploadFailure(result));
}

function extractHashtags(text: string): string[] {
  const regex = /#([a-zA-Z0-9_\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+)/gu;
  const tags = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) tags.add(match[1]);
  return [...tags];
}

async function readCreatedPost(response: Response, onWarning?: (message: string) => void): Promise<Post> {
  // The commit endpoint responds with `{ post }`; unwrap it at runtime so
  // callers receive the Post itself (the old `{ post: Post }['post']` cast was
  // type-only and silently returned the envelope).
  const data = (await response.json()) as { post: Post; pollError?: boolean };
  if (data.pollError) onWarning?.(t('composer.poll_create_failed'));
  return data.post;
}

export interface SubmitInput {
  text: string;
  selectedFile: File | null;
  selectedMedia: File[];
  selectedThumbnail: File | null;
  poll: PollData | null;
  /** Optional poll image uploaded alongside the post's poll. */
  pollImage?: File | null;
  /** Optional scheduled publish instant (ISO). Omit to publish immediately. */
  scheduledAt?: string | null;
  quotedPostId?: string;
  visibility?: PostVisibility;
  /** Called when the post was created but a secondary part (the poll) failed. */
  onWarning?: (message: string) => void;
}

export async function submitPost(input: SubmitInput): Promise<Post> {
  let postId: string | undefined;
  let gifKey: string | undefined;
  let zipKey: string | undefined;
  let swfKey: string | undefined;
  let attachments: Array<{ key: string; kind: string }> | undefined;
  let pollImageKey: string | undefined;
  let poll = input.poll;
  // A poll image is only meaningful with a poll; ignore stray files otherwise.
  const pollImageFile = poll ? (input.pollImage ?? null) : null;

  if (input.selectedMedia.length > 0) {
    const prepared = await prepareAttachments(input.selectedMedia, pollImageFile);
    postId = prepared.postId;
    const uploads: Promise<void>[] = prepared.uploads.map((u, i) => uploadFile(input.selectedMedia[i], u.uploadUrl));
    if (pollImageFile) {
      const slot = requirePollImage(prepared.pollImage);
      uploads.push(uploadFile(pollImageFile, slot.uploadUrl));
      pollImageKey = slot.key;
    }
    await Promise.all(uploads);
    attachments = prepared.uploads.map((u) => ({ key: u.key, kind: u.kind }));
  } else if (input.selectedFile) {
    const prepared = await preparePost(input.selectedFile, pollImageFile);
    postId = prepared.postId;
    const uploads: Promise<void>[] = [uploadFile(input.selectedFile, requireUpload(prepared).uploadUrl)];
    if (pollImageFile) {
      const slot = requirePollImage(prepared.pollImage);
      uploads.push(uploadFile(pollImageFile, slot.uploadUrl));
      pollImageKey = slot.key;
    }
    await Promise.all(uploads);
    const upload = requireUpload(prepared);
    if (upload.kind === 'zip') zipKey = upload.key;
    else if (upload.kind === 'swf') swfKey = upload.key;
    else gifKey = upload.key;
  } else if (pollImageFile) {
    const prepared = await preparePollImageOnly(pollImageFile);
    postId = prepared.postId;
    const slot = requirePollImage(prepared.pollImage);
    await uploadFile(pollImageFile, slot.uploadUrl);
    pollImageKey = slot.key;
  }

  if (poll && pollImageKey) poll = { ...poll, imageKey: pollImageKey };

  if (input.selectedThumbnail) {
    const form = new FormData();
    form.append('text', input.text);
    form.append('visibility', input.visibility ?? 'public');
    if (postId) form.append('postId', postId);
    if (gifKey) form.append('gifKey', gifKey);
    if (zipKey) form.append('payloadKey', zipKey);
    if (swfKey) form.append('swfKey', swfKey);
    form.append('thumbnail', input.selectedThumbnail);
    if (poll) form.append('poll', JSON.stringify(poll));
    if (input.scheduledAt) form.append('scheduledAt', input.scheduledAt);
    if (input.quotedPostId) form.append('quotedPostId', input.quotedPostId);
    const response = await fetch('/api/posts/commit', { method: 'POST', credentials: 'include', body: form });
    if (!response.ok) throw new Error(await responseErrorMessage(response, 'Failed to create post'));
    return readCreatedPost(response, input.onWarning);
  }

  const response = await fetch('/api/posts/commit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      postId: postId || crypto.randomUUID(),
      gifKey,
      zipKey,
      swfKey,
      attachments,
      text: input.text,
      hashtags: extractHashtags(input.text),
      visibility: input.visibility ?? 'public',
      poll: poll || undefined,
      scheduledAt: input.scheduledAt || undefined,
      quotedPostId: input.quotedPostId,
    }),
  });
  if (!response.ok) throw new Error(await responseErrorMessage(response, 'Failed to commit post'));
  return readCreatedPost(response, input.onWarning);
}

function requireUpload(prepared: PrepareResult): PreparedUpload {
  if (!prepared.upload) throw new Error('Invalid prepare response');
  return prepared.upload;
}
