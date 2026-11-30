// Attachment classification for ActivityPub payloads.
//
// Remote media is referenced by URL, never copied. Games and other archives
// are link-only documents so a remote instance can never execute code in a
// Flaxia surface.
export type RemoteAttachmentKind = 'image' | 'audio' | 'video' | 'document';
export interface RemoteAttachment {
  url: string;
  kind: RemoteAttachmentKind;
}

/** Classify a remote attachment. Games/archives become link-only "documents". */
export function remoteAttachmentKind(mediaType: string, pathname: string): RemoteAttachmentKind {
  const mt = mediaType.toLowerCase();
  if (mt.startsWith('image/')) return 'image';
  if (mt.startsWith('audio/')) return 'audio';
  if (mt.startsWith('video/')) return 'video';
  const ext = (pathname.split('/').pop() || '').split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif'].includes(ext)) return 'image';
  if (['mp3', 'wav', 'ogg', 'm4a', 'opus'].includes(ext)) return 'audio';
  if (['mp4', 'webm', 'mov', 'm4v'].includes(ext)) return 'video';
  // zip / html / swf / pdf / anything else: never execute or embed remote code,
  // expose it as a plain link instead.
  return 'document';
}
