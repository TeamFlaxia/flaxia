import type { Context } from 'hono';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { servePublicLoader } from '../functions/lib/game-loader-public.ts';
import { getPubliclyVisiblePost } from '../functions/lib/post-visibility.ts';
import { isKeyBlocked } from '../functions/lib/scan/db';
import { injectBaseTag } from '../functions/lib/wvfs-html-inject.ts';
import { cacheWvfsResponse } from '../functions/lib/wvfs-response-cache.ts';
import { splitRevisionPath } from '../functions/lib/wvfs-revision-path.ts';
import {
  copyHtmlToWvfs,
  ensureFileInWvfs,
  persistFileToWvfsR2,
  serveFileFromR2,
  serveFileFromWvfs,
} from '../functions/lib/wvfs-zip-server.ts';
import { serveGameLoaderAsset } from './lib/game-loader-routes';
import { GAME_SDK_IIFE } from './lib/game-sdk.generated';
import { MULTIPLAYER_SDK_IIFE } from './lib/multiplayer-sdk.generated';
import { pdfViewerAssetBody, pdfViewerAssetHeaders } from './lib/pdf-viewer-page';
import { serveHtmlPreviewAsset } from './lib/sandbox-html-preview';

type Bindings = {
  BUCKET: R2Bucket;
  DB: D1Database;
  CACHE?: KVNamespace;
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
};

const SANDBOX_CSP = [
  'sandbox allow-scripts allow-pointer-lock allow-forms allow-popups',
  "default-src 'self'",
  // Sandboxed `null` origin + sandbox origin itself: 'self' covers the serving
  // origin, `https:`/`http:` cover sandbox.flaxia.app AND http://localhost dev,
  // blob/data cover generated assets. JS still runs; opaque origin forced.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https: http:",
  "style-src 'self' 'unsafe-inline' data: blob: https: http:",
  'worker-src blob: https: http:',
  'img-src data: blob: https: http:',
  'media-src data: blob: https: http:',
  'font-src data: blob: https: http:',
  'connect-src data: blob: https: http: wss: ws:',
  'frame-src blob: data: https: http:',
  "frame-ancestors 'self' https://flaxia.app https://*.pages.dev http://localhost:5173 http://localhost:8787 http://localhost:8788",
].join('; ');

const ZIP_PREVIEW_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https:",
  "style-src 'self' 'unsafe-inline' data: blob: https:",
  "worker-src 'self' blob:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "font-src 'self' data: blob: https:",
  "connect-src 'self' data: blob: https: wss:",
  'frame-src blob: data: https:',
  'frame-ancestors https://flaxia.app https://*.pages.dev http://localhost:5173 http://localhost:8787 http://localhost:8788',
].join('; ');

const PDF_VIEWER_CSP = [
  "default-src 'none'",
  "script-src 'self' 'sha256-yycOqYL9BaNngo5Kyi8uDASsVTTN6jI7oEo5g7Z2x+c=' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' blob: data:",
  "connect-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  'frame-ancestors https://flaxia.app https://*.pages.dev http://localhost:5173 http://localhost:8787 http://localhost:8788',
].join('; ');

function withPdfViewerCsp(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', PDF_VIEWER_CSP);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function withZipPreviewCsp(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', ZIP_PREVIEW_CSP);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function withCsp(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', SANDBOX_CSP);
  if (headers.get('Content-Type')?.toLowerCase().startsWith('text/html')) {
    // HTML includes the current compatibility runtime even when game assets
    // are immutable. Revalidate it so sandbox fixes can reach existing games.
    headers.set('Cache-Control', 'public, no-cache');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const app = new Hono<{ Bindings: Bindings }>();

app.use('/*', cors());

// Sandboxed game documents run on an opaque `null` origin with no
// `allow-same-origin`. Resources under sandbox.flaxia.app are requested
// `no-cors` from there; without an explicit cross-origin resource policy,
// Firefox's Opaque Response Blocking can drop style.css / js/*.js / wasm /
// fonts with `NS_BINDING_ABORTED`. Emit CORP + CORS + nosniff everywhere.
app.use('/*', async (c, next) => {
  await next();
  if (!c.res.headers.has('Cross-Origin-Resource-Policy')) {
    c.res.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  }
  if (!c.res.headers.has('Access-Control-Allow-Origin')) {
    c.res.headers.set('Access-Control-Allow-Origin', '*');
  }
  if (!c.res.headers.has('X-Content-Type-Options')) {
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
  }
});

app.use('/*', async (c, next) => {
  await next();
  if (!c.res.headers.get('Content-Type')?.toLowerCase().startsWith('text/html')) return;
  // Cloudflare's injected analytics/challenge scripts assume cookie and child
  // document access that sandboxed games do not have. Keep HTML unmodified:
  // https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/
  const cacheControl = c.res.headers.get('Cache-Control');
  c.header('Cache-Control', cacheControl ? `${cacheControl}, no-transform` : 'no-transform');
});

async function serveZipPreviewAsset(
  c: Context<{ Bindings: Bindings }>,
  path: '/zip-preview.html' | '/zip-preview.js' | '/zip-preview-protocol.js',
): Promise<Response> {
  if (!c.env.ASSETS) return c.text('ZIP preview assets unavailable', 503);
  const assetUrl = new URL(path, c.req.url);
  const response = await c.env.ASSETS.fetch(new Request(assetUrl));
  if (!response.ok) return c.text('ZIP preview asset not found', 404);
  return withZipPreviewCsp(response);
}

app.get('/zip-preview', (c) => serveZipPreviewAsset(c, '/zip-preview.html'));
app.get('/zip-preview.html', (c) => serveZipPreviewAsset(c, '/zip-preview.html'));
app.get('/zip-preview.js', (c) => serveZipPreviewAsset(c, '/zip-preview.js'));
app.get('/zip-preview-protocol.js', (c) => serveZipPreviewAsset(c, '/zip-preview-protocol.js'));
app.get('/html-preview', (c) => serveHtmlPreviewAsset(c.env, c.req.url, '/html-preview.html'));
app.get('/html-preview.html', (c) => serveHtmlPreviewAsset(c.env, c.req.url, '/html-preview.html'));
app.get('/html-preview.js', (c) => serveHtmlPreviewAsset(c.env, c.req.url, '/html-preview.js'));

// Only the HTML entry carries `?version=<id>`; sub-resources inherit the
// `__wvfs__<etag>/` revision segment from the injected base href (see
// wvfs-html-inject.ts and wvfs-revision-path.ts).
async function serveWvfsFile(
  c: Context<{ Bindings: Bindings }>,
  postId: string,
  requestedPath: string,
  requestedVersion?: string,
): Promise<Response> {
  try {
    const { filePath, pinnedEtag } = splitRevisionPath(requestedPath);
    const isHtmlEntry = filePath === '' || filePath === 'index.html' || /\.html?$/i.test(filePath);
    const versionParam = requestedVersion && isHtmlEntry ? requestedVersion : undefined;
    let versionId = versionParam;
    // A post whose canonical payload is a versioned archive must never fall
    // back to the initial upload: doing so makes Thread/Arcade show v1 forever.
    let versionedPost = Boolean(versionParam);

    if (!c.env.BUCKET) {
      return c.json({ error: 'Storage not available' }, 500);
    }

    // 1. Find the ZIP/payload key and fail closed before any fast path. The
    // CDN-cached WVFS files are immutable, so a blocked archive can otherwise
    // keep serving extracted bytes after the scan verdict lands.
    let zipKey: string | null = null;
    let payloadEtag: string | undefined;

    // The sandbox origin has no session context, so every posts-derived key
    // must belong to a publicly visible post. Without this gate anyone holding
    // a `postId` could pull private/direct, hidden or draft game archives
    // straight off the sandbox origin (see game-loader-public.ts for the
    // loader-side invariant this mirrors).
    let postResult: { payload_key: string } | null = null;
    let postResolved = false;
    if (c.env.DB) {
      try {
        postResult = await getPubliclyVisiblePost<{ payload_key: string }>(c.env.DB, postId, 'payload_key');
        postResolved = true;
      } catch {
        // Fail closed: this origin has no session context, so an unresolved
        // post must never reach version/ad/guessed zip+html key resolution.
        return c.text('Not found', 404);
      }
    }

    if (!versionId && postResult?.payload_key) {
      const escapedPostId = postId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const versionMatch = postResult.payload_key.match(new RegExp(`^versions/${escapedPostId}/([^/]+)\\.zip$`));
      if (versionMatch) {
        // Resolve to the version-specific lookup path.
        versionId = versionMatch[1];
        versionedPost = true;
      } else {
        const obj = await c.env.BUCKET.head(postResult.payload_key);
        if (obj) {
          zipKey = postResult.payload_key;
          payloadEtag = obj.etag;
        }
      }
    }

    // Versioned archives are only reachable when the owning post resolved as
    // publicly visible; an unresolved post can never reach this lookup.
    if (c.env.DB && versionId && postResult) {
      try {
        const versionResult = (await c.env.DB.prepare(
          'SELECT payload_key FROM game_versions WHERE post_id = ? AND id = ?',
        )
          .bind(postId, versionId)
          .first()) as { payload_key: string } | null;
        if (versionResult?.payload_key) {
          const obj = await c.env.BUCKET.head(versionResult.payload_key);
          if (obj) {
            zipKey = versionResult.payload_key;
            payloadEtag = obj.etag;
          }
        }
      } catch {
        // proceed without version lookup on DB failure
      }
    }

    if (!zipKey && c.env.DB) {
      try {
        const adResult = (await c.env.DB.prepare(
          "SELECT payload_key FROM ads WHERE id = ? AND payload_type = 'zip' AND active = 1",
        )
          .bind(postId)
          .first()) as { payload_key: string } | null;
        if (adResult?.payload_key) {
          const obj = await c.env.BUCKET.head(adResult.payload_key);
          if (obj) {
            zipKey = adResult.payload_key;
            payloadEtag = obj.etag;
          }
        }
      } catch {
        // proceed without ad lookup on DB failure
      }
    }

    if (!zipKey && versionedPost) {
      // The current release could not be resolved. Serving the original
      // archive here would silently roll the player back to v1.
      return c.text('Not found', 404);
    }

    if (!zipKey) {
      // DM media is private and must be served by the main origin, which can
      // authorize the requester. The sandbox origin has no session context, so
      // it must never serve `dm/` keys. The legacy `zip/`/`html/` fallback is
      // likewise gated on a publicly visible post: a bare R2 key guess must
      // not serve private payloads.
      // Fail-closed invariant: with a DB configured the guessed `zip/`/`html/`
      // fallback may only run for a post that resolved as publicly visible.
      // A lookup throw returned 404 above; a null (private/draft/hidden) row
      // is blocked here. No-DB dev/test keeps the legacy fallback.
      if (postResolved && !postResult) {
        return c.text('Not found', 404);
      }
      const keysToTry = [`zip/${postId}.zip`, `html/${postId}.html`];
      for (const key of keysToTry) {
        const obj = await c.env.BUCKET.head(key);
        if (obj) {
          zipKey = key;
          payloadEtag = obj.etag;
          break;
        }
      }
    }

    if (!zipKey) {
      return c.text('Not found', 404);
    }

    if (await isKeyBlocked(c.env.CACHE, zipKey, c.env.DB)) {
      return c.text('Not found', 404);
    }

    // The scan gate above runs even on cache hits. Key by the actual archive
    // revision, not just the public URL, which can point to a new release.
    const sourceKey = zipKey;
    const source = payloadEtag ? { key: sourceKey, etag: payloadEtag } : undefined;
    const response = await cacheWvfsResponse(
      c.req.raw,
      { postId, filePath, versionId, payloadKey: sourceKey, payloadEtag, pinnedEtag },
      async () => {
        // 2. Try pre-extracted R2 files (fast path — persists across workers, CDN-cacheable)
        let response = await serveFileFromR2(c.env.BUCKET, postId, filePath, versionId, source);
        if (response) return response;

        // 3. Try in-memory cache (second fast path)
        response = await serveFileFromWvfs(postId, filePath, versionId, source);
        if (response) return response;

        // 3a. Direct HTML file — serve from R2 directly (not a ZIP)
        if (sourceKey.endsWith('.html')) {
          const obj = await c.env.BUCKET.get(sourceKey, {
            onlyIf: source ? { etagMatches: source.etag } : undefined,
          });
          if (obj && 'text' in obj) {
            const htmlContent = await obj.text();
            const withoutCsp = htmlContent.replace(
              /<meta[^>]*http-equiv=["']Content-Security-Policy["'][^>]*\/?>/gi,
              '',
            );
            const modifiedHtml = injectBaseTag(withoutCsp, postId, '', source?.etag);
            c.executionCtx.waitUntil(copyHtmlToWvfs(c.env.BUCKET, sourceKey, postId, source));
            return new Response(modifiedHtml, {
              headers: {
                'Content-Type': 'text/html',
                'Cache-Control': 'public, max-age=3600',
                'Access-Control-Allow-Origin': '*',
              },
            });
          }
        }

        // 4. Try progressive extraction: parse central dir + extract just this file
        const loaded = await ensureFileInWvfs(c.env.BUCKET, sourceKey, postId, filePath, versionId, source);
        if (loaded) {
          response = await serveFileFromWvfs(postId, filePath, versionId, source);
          if (response) {
            // Persist just this file to R2 so subsequent requests skip extraction.
            // Deliberately not a full-archive extraction: that would exceed the
            // CPU/subrequest limits on the free plan.
            c.executionCtx.waitUntil(persistFileToWvfsR2(c.env.BUCKET, postId, filePath, versionId, source));
            return response;
          }
        }

        // 5. Lazy extraction failed — the requested file is not present in this ZIP.
        // Avoid full-archive decompression in the request path (CPU time limit).
        console.warn(`WVFS: File not found after lazy extraction: ${filePath} (sourceKey: ${sourceKey})`);
        return c.text('Not found', 404);
      },
      (pending) => c.executionCtx.waitUntil(pending),
    );
    return withCsp(response);
  } catch (error: unknown) {
    console.error('WVFS error:', error);
    if (error instanceof Error && error.message.includes('Path traversal')) {
      console.warn('Security violation: Path traversal attempt detected');
    }
    return c.text('Internal server error', 500);
  }
}

app.get('/game-loader/*', (c) => serveGameLoaderAsset(c));
app.get('/api/game-loader/:postId', (c) => servePublicLoader(c));
app.get('/api/game-loader/:postId/archive', (c) => servePublicLoader(c));

app.get('/api/wvfs-zip/:postId/*', (c) => {
  const postId = c.req.param('postId');
  const basePath = `/api/wvfs-zip/${postId}`;
  const filePath = c.req.path.replace(basePath, '').replace(/^\//, '') || 'index.html';
  return serveWvfsFile(c, postId, filePath, c.req.query('version'));
});

app.get('/', (c) => c.json({ status: 'ok', worker: 'flaxia-sandbox' }, 200));

app.get('/favicon.ico', (c) => c.body(null, 204));

async function serveGameStorageRuntime(c: Context<{ Bindings: Bindings }>): Promise<Response> {
  if (!c.env.ASSETS) return c.text('Game storage runtime unavailable', 503);
  const assetUrl = new URL('/game-storage-runtime.js', c.req.url);
  const response = await c.env.ASSETS.fetch(new Request(assetUrl));
  if (!response.ok) return c.text('Game storage runtime not found', 404);

  const headers = new Headers(response.headers);
  headers.set('Content-Type', 'text/javascript; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

app.get('/api/game-storage-runtime.js', (c) => serveGameStorageRuntime(c));

// Trusted compatibility broker for legacy game localStorage. New saves live
// on the Flaxia origin; this endpoint remains outside the worker's CSP sandbox
// so existing sandbox-origin saves can be migrated. Untrusted game documents
// continue to receive SANDBOX_CSP.
app.get('/api/game-storage', (c) => {
  const html = `<!doctype html><meta charset="utf-8"><script type="module">
    import {
      clearGameStorage,
      loadGameStorageSnapshot,
      removeGameStorageValue,
      setGameStorageValue,
    } from '/api/game-storage-runtime.js';

    (function(){
      'use strict';
      var allowedOrigins=new Set(['https://flaxia.app','http://localhost:5173','http://localhost:8787','http://localhost:8788']);
      function send(origin,message){try{window.parent.postMessage(message,origin)}catch{}}
      window.addEventListener('message',function(event){
        if(event.source!==window.parent||!allowedOrigins.has(event.origin))return;
        var message=event.data;
        if(!message||typeof message!=='object')return;
        var namespace=typeof message.namespace==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(message.namespace)?message.namespace:null;
        if(!namespace)return;
        try{
          if(message.type==='FLAXIA_STORAGE_READ'&&typeof message.requestId==='string'){
            var snapshot=loadGameStorageSnapshot(localStorage,namespace);
            send(event.origin,{type:'FLAXIA_STORAGE_SNAPSHOT',requestId:message.requestId,entries:Object.entries(snapshot)});
          }else if(message.type==='FLAXIA_STORAGE_SET'&&typeof message.key==='string'&&typeof message.value==='string'){
            setGameStorageValue(localStorage,namespace,message.key,message.value);
          }else if(message.type==='FLAXIA_STORAGE_REMOVE'&&typeof message.key==='string'){
            removeGameStorageValue(localStorage,namespace,message.key);
          }else if(message.type==='FLAXIA_STORAGE_CLEAR'){
            clearGameStorage(localStorage,namespace);
          }
        }catch(error){send(event.origin,{type:'FLAXIA_STORAGE_ERROR',message:String(error)})}
      });
      window.parent.postMessage({type:'FLAXIA_STORAGE_BROKER_READY'},'*');
    })();
  </script>`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self' 'unsafe-inline'; frame-ancestors https://flaxia.app http://localhost:5173 http://localhost:8787 http://localhost:8788",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
});

app.get('/sdk/multiplayer.js', (c) => {
  return c.body(MULTIPLAYER_SDK_IIFE, 200, {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'public, max-age=86400',
  });
});

// Flaxia Game SDK — the unified sandbox-side wrapper (multiplayer, score,
// fullscreen, fresh). Games load it with a single script tag; see
// docs/developer/game-api.md.
app.get('/sdk/game.js', (c) => {
  return c.body(GAME_SDK_IIFE, 200, {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'public, max-age=86400',
  });
});

// PDF viewer page and the pdf.js files it imports. The viewer runs *inside*
// this origin so untrusted documents are parsed by pdf.js in a frame the main
// origin does not own — the browser's built-in PDF plugin can never be shown
// in a sandboxed frame (whatwg/html#6946), and main-origin parsing would turn
// a pdf.js bug into site-wide XSS. See src/lib/pdf-viewer-page.ts.
app.get('/pdf/*', (c) => {
  const asset = c.req.path.slice('/pdf/'.length);
  const body = pdfViewerAssetBody(asset);
  const headers = pdfViewerAssetHeaders(asset);
  if (body === null || headers === null) return c.text('Not found', 404);
  return withPdfViewerCsp(new Response(body, { headers }));
});

// Sub-resource requests are served by the explicit `/api/wvfs-zip/:postId/*`
// route (the injected <base href> keeps them under that prefix). The former
// Referer-derived fallback is removed: `Referer` is attacker-controlled and
// must never select a postId for file serving. Fail closed (404).
app.notFound((c) => c.text('Not found', 404));

export default {
  fetch: (request: Request, env: Bindings, ctx: ExecutionContext) => {
    return app.fetch(request, env, ctx);
  },
};
