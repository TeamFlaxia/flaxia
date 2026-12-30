import type { Context } from 'hono';

const CDNS = 'https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://esm.sh';

// Trusted shell CSP for `/html-preview`: the shell loads `/html-preview.js`
// from 'self' and renders untrusted model HTML in a nested `allow-scripts`
// srcdoc iframe whose own meta CSP is upstream HtmlView's strict policy.
export const HTML_PREVIEW_CSP = [
  "default-src 'none'",
  `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${CDNS}`,
  `style-src 'self' 'unsafe-inline' ${CDNS} https://fonts.googleapis.com`,
  `font-src ${CDNS} https://fonts.gstatic.com data:`,
  'img-src data: blob: https:',
  'media-src data: blob:',
  `connect-src ${CDNS}`,
  'worker-src blob:',
  "frame-src 'self' blob: data:",
  "form-action 'none'",
  "base-uri 'none'",
  'frame-ancestors https://flaxia.app https://*.pages.dev http://localhost:5173 http://localhost:8787 http://localhost:8788',
].join('; ');

export type HtmlPreviewAssetPath = '/html-preview.html' | '/html-preview.js';

type AssetEnv = { ASSETS?: { fetch: (request: Request) => Promise<Response> } };

export function withHtmlPreviewHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', HTML_PREVIEW_CSP);
  // The shell itself embeds CDN-backed model pages under the app's COEP
  // require-corp isolation; credentialless keeps nested loads possible while
  // the app iframe also carries the credentialless attribute.
  headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function serveHtmlPreviewAsset<E extends AssetEnv>(
  c: Context<{ Bindings: E }>,
  path: HtmlPreviewAssetPath,
): Promise<Response> {
  if (!c.env.ASSETS) return c.text('HTML preview assets unavailable', 503);
  const assetUrl = new URL(path, c.req.url);
  const response = await c.env.ASSETS.fetch(new Request(assetUrl));
  if (!response.ok) return c.text('HTML preview asset not found', 404);
  return withHtmlPreviewHeaders(response);
}
