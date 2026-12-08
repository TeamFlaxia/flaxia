// Serve the Flaxia Computers desktop data disk: /computers/debian-desktop.kwsparse.gz.
//
// A kwdata image with Firefox, its GL stack and OpenCode installed in the
// Debian overlay upper, in unkernel's kwsparse format (gzipped). Settings
// imports it as the account's data disk, replacing what is there. It is too
// large for one R2 object through wrangler (300 MiB), so it is stored as two
// parts and streamed here in order.
import type { BlobStore } from '../../../../functions/lib/ports/index.ts';
import type { RequestHandler } from './$types';

const KEYS = ['computers/debian-desktop.kwsparse.gz.part0', 'computers/debian-desktop.kwsparse.gz.part1'];

const handle: RequestHandler = async ({ request, platform }) => {
  const bucket = (platform?.env as { BUCKET?: BlobStore } | undefined)?.BUCKET;
  if (!bucket) return new Response('Computers image storage is unavailable.', { status: 503 });

  const heads = await Promise.all(KEYS.map((key) => bucket.head(key)));
  if (heads.some((head) => !head)) return new Response('The desktop disk has not been installed.', { status: 404 });
  const size = heads.reduce((n, head) => n + (head?.size ?? 0), 0);
  const headers: Record<string, string> = {
    'Cache-Control': 'public, max-age=0, must-revalidate',
    'Content-Length': String(size),
    'Content-Type': 'application/gzip',
  };
  if (request.method === 'HEAD') return new Response(null, { headers });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const key of KEYS) {
          const object = await bucket.get(key);
          if (!object?.body) throw new Error(`${key} disappeared`);
          const reader = object.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            controller.enqueue(value);
          }
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(stream, { headers });
};

export const GET = handle;
export const HEAD = handle;
