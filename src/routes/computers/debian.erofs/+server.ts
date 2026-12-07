// Serve the Flaxia Computers distro image: /computers/debian.erofs.
//
// The 74 MiB image is gitignored and cannot ship in the Pages bundle (25 MiB
// per file), so it lives in the `flaxia-content` R2 bucket and this same-origin
// route streams it. Same origin keeps it usable under COEP, and unkernel reads
// it lazily with Range requests, which are forwarded to R2.
import type { BlobStore } from '../../../../functions/lib/ports/index.ts';
import { parseByteRange } from '../../../lib/computers/image-range.ts';
import type { RequestHandler } from './$types';

const IMAGE_KEY = 'computers/debian.erofs';

const handle: RequestHandler = async ({ request, platform }) => {
  // The R2 binding satisfies BlobStore; route code stays on the port type so
  // no Cloudflare dependency leaks past the adapter boundary.
  const bucket = (platform?.env as { BUCKET?: BlobStore } | undefined)?.BUCKET;
  if (!bucket) return new Response('Computers image storage is unavailable.', { status: 503 });

  const head = await bucket.head(IMAGE_KEY);
  if (!head) return new Response('The Computers image has not been installed.', { status: 404 });

  const size = head.size;
  const etag = head.httpEtag;
  const common: Record<string, string> = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=0, must-revalidate',
    'Content-Type': 'application/octet-stream',
    ETag: etag,
  };

  if (request.method === 'HEAD') {
    return new Response(null, { headers: { ...common, 'Content-Length': String(size) } });
  }

  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch?.split(',').some((tag) => tag.trim() === etag)) {
    return new Response(null, { status: 304, headers: common });
  }

  const range = parseByteRange(request.headers.get('range'), size);
  if (range === 'invalid') {
    return new Response(null, {
      status: 416,
      headers: { ...common, 'Content-Range': `bytes */${size}` },
    });
  }

  const object = await bucket.get(
    IMAGE_KEY,
    range ? { range: { offset: range.offset, length: range.length } } : undefined,
  );
  if (!object?.body) return new Response('The Computers image has not been installed.', { status: 404 });

  const headers = new Headers(common);
  headers.set('Content-Length', String(range ? range.length : size));
  if (range) {
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
  }
  return new Response(object.body, { status: range ? 206 : 200, headers });
};

export const GET = handle;
export const HEAD = handle;
