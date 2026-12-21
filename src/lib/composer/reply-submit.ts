// Reply submission pipeline extracted from the legacy DOM controller.
import type { MediaAnchor } from '../../../shared/media-anchors.ts';
import type { Post } from '../../../shared/types/post.ts';
import { responseErrorMessage } from '../http-error.ts';
import { t } from '../i18n.ts';
import { describeUploadFailure, uploadFileBody } from '../upload.ts';

export class AuthRequiredError extends Error {
  constructor() {
    super(t('reply_composer.error_auth_required'));
  }
}

function extractHashtags(text: string): string[] {
  const regex = /#([a-zA-Z0-9_\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+)/gu;
  const tags = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) tags.add(match[1]);
  return [...tags];
}

async function prepareReply(
  postId: string,
  file: File,
): Promise<{ replyId: string; gifUploadUrl: string; gifKey: string }> {
  const response = await fetch(`/api/posts/${postId}/replies/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ filename: file.name, contentType: file.type }),
  });
  if (response.status === 401) throw new AuthRequiredError();
  if (!response.ok) throw new Error(await responseErrorMessage(response, 'Failed to prepare reply'));
  return (await response.json()) as { replyId: string; gifUploadUrl: string; gifKey: string };
}

async function uploadFile(file: File, url: string): Promise<void> {
  const result = await uploadFileBody(file, url, file.type);
  if (!result.ok) throw new Error(describeUploadFailure(result));
}

async function commitReply(
  postId: string,
  replyId: string | undefined,
  gifKey: string | undefined,
  text: string,
  media?: MediaAnchor,
): Promise<Post> {
  const response = await fetch(`/api/posts/${postId}/replies/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      replyId: replyId || crypto.randomUUID(),
      gifKey,
      text,
      hashtags: extractHashtags(text),
      media,
    }),
  });
  if (response.status === 401) throw new AuthRequiredError();
  if (!response.ok) throw new Error(await responseErrorMessage(response, 'Failed to commit reply'));
  return ((await response.json()) as { reply: Post }).reply;
}

/** Target of a reply addressed to a Note on another instance. */
export interface RemoteReplyTarget {
  postId: string;
  actorUrl: string;
  handle: string;
}

/** Post a reply to a federated Note through the signed AP reply endpoint. */
export async function submitFederatedReply(
  target: RemoteReplyTarget,
  text: string,
  visibility: 'public' | 'unlisted',
): Promise<Post> {
  const response = await fetch(`/api/federated/posts/${encodeURIComponent(target.postId)}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      text,
      visibility,
      // A client id makes a retried submission an idempotent no-op.
      postId: crypto.randomUUID(),
    }),
  });
  if (response.status === 401) throw new AuthRequiredError();
  if (!response.ok) throw new Error(await responseErrorMessage(response, 'Failed to send federated reply'));
  return ((await response.json()) as { post: Post }).post;
}

export async function submitReply(postId: string, file: File | null, text: string, media?: MediaAnchor): Promise<Post> {
  let replyId: string | undefined;
  let gifKey: string | undefined;
  if (file) {
    const prepared = await prepareReply(postId, file);
    replyId = prepared.replyId;
    gifKey = prepared.gifKey;
    await uploadFile(file, prepared.gifUploadUrl);
  }
  return commitReply(postId, replyId, gifKey, text, media);
}
