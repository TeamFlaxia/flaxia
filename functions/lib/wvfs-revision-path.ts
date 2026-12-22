// Sub-resource URLs inherit the `__wvfs__<etag>/` revision segment from the
// base href injected by wvfs-html-inject.ts. The segment is stripped before
// any file resolution; it only controls browser caching.
const REVISION_SEGMENT = '__wvfs__';

export function splitRevisionPath(filePath: string): { filePath: string; pinnedEtag?: string } {
  const [first, ...rest] = filePath.split('/');
  if (!first?.startsWith(REVISION_SEGMENT)) return { filePath };
  let pinnedEtag: string | undefined;
  try {
    const decoded = decodeURIComponent(first.slice(REVISION_SEGMENT.length));
    if (/^[A-Za-z0-9._-]{1,128}$/.test(decoded)) pinnedEtag = decoded;
  } catch {
    // Malformed escape: strip the segment, never pin.
  }
  return { filePath: rest.join('/') || 'index.html', pinnedEtag };
}
