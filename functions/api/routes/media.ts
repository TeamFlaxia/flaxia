import type { Context } from 'hono';
import { Hono } from 'hono';
import { createCloudflareServices } from '../../lib/adapters/cloudflare/index.ts';
import { isAdmin } from '../../lib/admin.ts';
import { parseAttachmentKey } from '../../lib/attachments';
import { getMeWithSession, getSessionToken } from '../../lib/auth';
import { servePublicLoader } from '../../lib/game-loader-public.ts';
import { resolveLatestGamePayloadKey, resolveVersionPayloadKey } from '../../lib/game-version-key.ts';
import { handleMediaUpload } from '../../lib/media-upload.ts';
import { checkRateLimit, getClientIp } from '../../lib/rate-limit';
import { isKeyBlocked } from '../../lib/scan/db';
import {
  handleRangeRequest,
  isAllowedImageMime,
  isAllowedOrigin,
  MEDIA_SECURITY_HEADERS,
  requireAuth,
} from '../helpers';
import type { Bindings, Variables } from '../types';
import { visibilityFilter } from './posts/helpers.ts';

const media = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// Native download transport is scoped to the main first-party API origin.
media.get('/game-loader/:postId', (c) => servePublicLoader(c));
media.get('/game-loader/:postId/archive', (c) => servePublicLoader(c));

type MediaContext = Context<{ Bindings: Bindings; Variables: Variables }>;

/**
 * Legacy DM media keys (`dm/...`) are no longer served — the direct-message
 * feature has been removed. Keys flagged by an async scan verdict (ClamAV /
 * blocklist callback) are also withheld: the verdict writes a KV marker, so
 * this costs one KV read on top of the rate-limit read already on this path.
 */
async function canAccessMediaKey(c: MediaContext, key: string): Promise<boolean> {
  if (key.startsWith('dm/')) return false;
  if (await isKeyBlocked(c.env.CACHE, key, c.env.DB)) return false;
  return true;
}

/**
 * Media GETs for images/audio/video/documents deliberately skip session
 * resolution in authMiddleware to keep the hot path cheap, so `c.get('user')`
 * is explicitly null there. Resolve the session lazily, only for media that
 * is not publicly readable; public requests stay as cheap as before.
 */
async function mediaViewer(c: MediaContext): Promise<Variables['user']> {
  const contextViewer = c.get('user');
  if (contextViewer) return contextViewer;
  const token = getSessionToken(c.req.raw);
  if (!token) return null;
  const session = await getMeWithSession(c.env as unknown as Env, token);
  return session?.user ?? null;
}

type MediaPostRow = {
  id: string;
  user_id: string;
  hidden: number | null;
  status: string;
  visibility: string | null;
};

/** `public` here means "safe for shared/CDN caching". */
type MediaAccess = { allowed: boolean; public: boolean };

async function evaluateMediaPostAccess(c: MediaContext, row: MediaPostRow): Promise<MediaAccess> {
  const visibility = row.visibility ?? 'public';
  const isPublic = (visibility === 'public' || visibility === 'unlisted') && !row.hidden && row.status === 'published';
  if (isPublic) return { allowed: true, public: true };

  // Hidden/unpublished files stay owner+admin only, as before.
  const viewer = await mediaViewer(c);
  const privileged = Boolean(viewer && (viewer.id === row.user_id || isAdmin(c.env, viewer)));
  if (row.hidden || row.status !== 'published') return { allowed: privileged, public: false };
  if (privileged) return { allowed: true, public: false };

  // Private = author + local followers, direct = author + mentioned local
  // users. Reuse the same predicate the timeline uses, so a media key cannot
  // bypass the post's visibility.
  const filter = visibilityFilter(viewer?.id);
  const allowed = await c.env.DB.prepare(`SELECT p.id FROM posts p WHERE p.id = ? ${filter.sql}`)
    .bind(row.id, ...filter.params)
    .first<{ id: string }>();
  return { allowed: Boolean(allowed), public: false };
}

/**
 * Moderation and visibility are not optional for media: a hidden, private or
 * unpublished post must not keep serving its payload to everyone. The owner
 * and admins keep access (plus followers / mentioned users for private and
 * direct posts) so review, edits and restoration still work.
 */
async function postMediaAllowed(c: MediaContext, postId: string): Promise<MediaAccess> {
  const row = await c.env.DB.prepare(
    `SELECT p.id, p.user_id, p.hidden, p.status, COALESCE(p.visibility, 'public') AS visibility
     FROM posts p WHERE p.id = ?`,
  )
    .bind(postId)
    .first<MediaPostRow>();
  if (!row) return { allowed: true, public: true }; // key without a post row: keep the previous behavior
  return evaluateMediaPostAccess(c, row);
}

/**
 * Same rule as postMediaAllowed for routes addressed by media key instead of
 * post id (legacy gif/payload/swf/thumbnail keys). Attachment keys are
 * resolved through post_attachments; avatar/header keys stay unaffected.
 */
async function postKeyMediaAllowed(c: MediaContext, key: string): Promise<MediaAccess> {
  const row = await c.env.DB.prepare(
    `SELECT p.id, p.user_id, p.hidden, p.status, COALESCE(p.visibility, 'public') AS visibility
     FROM posts p
     WHERE p.gif_key = ? OR p.payload_key = ? OR p.swf_key = ? OR p.thumbnail_key = ?
     LIMIT 1`,
  )
    .bind(key, key, key, key)
    .first<MediaPostRow>();
  if (row) return evaluateMediaPostAccess(c, row);

  // Multi-media attachment lookups enforce the same visibility decision.
  // Let database errors reach the route's error handler; serving bytes after
  // a failed authorization lookup would expose private attachments.
  const attached = await c.env.DB.prepare(
    `SELECT p.id, p.user_id, p.hidden, p.status, COALESCE(p.visibility, 'public') AS visibility
     FROM post_attachments a JOIN posts p ON p.id = a.post_id WHERE a.r2_key = ? LIMIT 1`,
  )
    .bind(key)
    .first<MediaPostRow>();
  if (attached) return evaluateMediaPostAccess(c, attached);
  return { allowed: true, public: true };
}

/**
 * Cache-Control for media responses. Kept short so an async scan verdict or a
 * moderation hide lands quickly; the previous 24h/1y windows could serve a
 * blocked file long after the KV/D1 verdict was written.
 */
const MEDIA_CACHE_CONTROL = 'public, max-age=300, s-maxage=300, stale-while-revalidate=60';

/**
 * Anything that required viewer authorization must never enter a shared CDN
 * cache: the key is guessable and the same URL would otherwise serve a
 * private/direct attachment to the next anonymous visitor.
 */
function mediaCacheControl(isPublic: boolean): string {
  return isPublic ? MEDIA_CACHE_CONTROL : 'private, no-store';
}

/**
 * Does a detected MIME type belong in an attachment slot of this kind?
 *
 * Exhaustive over AttachmentKind on purpose: the previous nested ternary
 * defaulted to the video check, so a new kind would have silently accepted
 * (or rejected) the wrong files instead of failing the type check.
 */
// PUT /api/upload/:key — direct file upload endpoint (requires auth + ownership of pending post)
function safeMediaContentType(key: string, stored: string | undefined, family: 'audio' | 'video'): string | null {
  const prefix = `${family}/`;
  if (stored && stored.startsWith(prefix)) return stored;
  const extension = key.split('.').pop()?.toLowerCase() ?? '';
  const byExtension: Record<'audio' | 'video', Record<string, string>> = {
    audio: { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', webm: 'audio/webm' },
    video: { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' },
  };
  return byExtension[family][extension] ?? null;
}

media.put('/upload/*', requireAuth, async (c) => {
  const services = createCloudflareServices(c.env, c.executionCtx);
  return handleMediaUpload(c, c.env, services);
});

// GET /api/images/* - proxy images from R2
media.get('/images/*', async (c) => {
  try {
    const key = c.req.path.replace('/api/images/', '');

    if (!key) {
      return c.json({ error: 'Missing image key' }, 400);
    }

    if (!(await canAccessMediaKey(c, key))) {
      return c.json({ error: 'Image not found' }, 404);
    }

    const imageAccess = c.env.DB ? await postKeyMediaAllowed(c, key) : { allowed: true, public: true };
    if (!imageAccess.allowed) {
      return c.json({ error: 'Image not found' }, 404);
    }
    const imageCacheControl = mediaCacheControl(imageAccess.public);

    // Rate limit: 100 requests per minute per IP
    const clientIp = getClientIp(c.req.raw);
    if (!(await checkRateLimit(c.env.CACHE, `img:${clientIp}`, { maxRequests: 100, windowSeconds: 60 }))) {
      return c.json({ error: 'Rate limit exceeded' }, 429);
    }

    if (!c.env.BUCKET) {
      return c.json({ error: 'Storage not available' }, 500);
    }

    // Get object from R2
    const object = await c.env.BUCKET.get(key);

    if (!object) {
      // Special handling for default-avatar
      if (key === 'default-avatar') {
        const defaultAvatarSvg = `<svg width="40" height="40" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg">
          <circle cx="20" cy="20" r="20" fill="#e5e7eb"/>
          <circle cx="20" cy="15" r="6" fill="#9ca3af"/>
          <ellipse cx="20" cy="32" rx="10" ry="6" fill="#9ca3af"/>
        </svg>`;

        return new Response(defaultAvatarSvg, {
          headers: {
            'Content-Type': 'image/svg+xml',
            'Cache-Control': imageCacheControl,
            'Access-Control-Allow-Origin': 'https://flaxia.app',
            ...MEDIA_SECURITY_HEADERS,
          },
        });
      }

      return c.json({ error: 'Image not found' }, 404);
    }

    // Never serve a non-image R2 key from the image proxy. A user-uploaded
    // HTML/SVG document returned inline here would run on the main origin.
    const contentType = object.httpMetadata?.contentType || 'image/jpeg';
    if (!isAllowedImageMime(contentType)) {
      return c.json({ error: 'Image not found' }, 404);
    }

    // Return the image with proper headers
    return new Response(object.body, {
      headers: {
        'Content-Type': contentType,
        'Cache-Control': imageCacheControl,
        'Access-Control-Allow-Origin': 'https://flaxia.app',
        'Content-Disposition': 'inline',
        ...MEDIA_SECURITY_HEADERS,
      },
    });
  } catch (error: unknown) {
    console.error('Image proxy error:', error);
    return c.json({ error: 'Failed to fetch image' }, 500);
  }
});

// GET /api/audio/* - proxy audio files from R2
media.get('/audio/*', async (c) => {
  try {
    const key = c.req.path.replace('/api/audio/', '');

    if (!key) {
      return c.json({ error: 'Missing audio key' }, 400);
    }

    if (!(await canAccessMediaKey(c, key))) {
      return c.json({ error: 'Audio not found' }, 404);
    }

    const audioAccess = c.env.DB ? await postKeyMediaAllowed(c, key) : { allowed: true, public: true };
    if (!audioAccess.allowed) {
      return c.json({ error: 'Audio not found' }, 404);
    }

    // Rate limit: 60 requests per minute per IP
    const clientIp = getClientIp(c.req.raw);
    if (!(await checkRateLimit(c.env.CACHE, `aud:${clientIp}`, { maxRequests: 60, windowSeconds: 60 }))) {
      return c.json({ error: 'Rate limit exceeded' }, 429);
    }

    if (!c.env.BUCKET) {
      return c.json({ error: 'Storage not available' }, 500);
    }

    const object = await c.env.BUCKET.get(key);

    if (!object) {
      return c.json({ error: 'Audio not found' }, 404);
    }

    const contentType = safeMediaContentType(key, object.httpMetadata?.contentType, 'audio');
    if (!contentType) {
      return c.json({ error: 'Audio not found' }, 404);
    }

    const response = await handleRangeRequest(c, key, object, contentType);
    if (!audioAccess.public) response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch (error: unknown) {
    console.error('Audio proxy error:', error);
    return c.json({ error: 'Failed to fetch audio' }, 500);
  }
});

// GET /api/video/* - proxy video files from R2
media.get('/video/*', async (c) => {
  try {
    const key = c.req.path.replace('/api/video/', '');

    if (!key) {
      return c.json({ error: 'Missing video key' }, 400);
    }

    if (!(await canAccessMediaKey(c, key))) {
      return c.json({ error: 'Video not found' }, 404);
    }

    const videoAccess = c.env.DB ? await postKeyMediaAllowed(c, key) : { allowed: true, public: true };
    if (!videoAccess.allowed) {
      return c.json({ error: 'Video not found' }, 404);
    }

    // Rate limit: 30 requests per minute per IP
    const clientIp = getClientIp(c.req.raw);
    if (!(await checkRateLimit(c.env.CACHE, `vid:${clientIp}`, { maxRequests: 30, windowSeconds: 60 }))) {
      return c.json({ error: 'Rate limit exceeded' }, 429);
    }

    if (!c.env.BUCKET) {
      return c.json({ error: 'Storage not available' }, 500);
    }

    const object = await c.env.BUCKET.get(key);

    if (!object) {
      return c.json({ error: 'Video not found' }, 404);
    }

    const contentType = safeMediaContentType(key, object.httpMetadata?.contentType, 'video');
    if (!contentType) {
      return c.json({ error: 'Video not found' }, 404);
    }

    const response = await handleRangeRequest(c, key, object, contentType);
    if (!videoAccess.public) response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch (error: unknown) {
    console.error('Video proxy error:', error);
    return c.json({ error: 'Failed to fetch video' }, 500);
  }
});

// GET /api/documents/* - download file attachments from R2
//
// Content-Disposition forces downloads, keeping arbitrary uploaded formats
// away from the main origin's document renderer.
//
// Framing stays denied (X-Frame-Options: DENY from MEDIA_SECURITY_HEADERS):
// the timeline opens documents as top-level tabs, and a PDF framed inside a
// sandboxed iframe would be blocked by the browser anyway (the spec forbids
// plugin content — which includes PDFs — in sandboxed frames, whatwg/html#6946).
media.get('/documents/*', async (c) => {
  try {
    const key = c.req.path.replace('/api/documents/', '');

    if (!key) {
      return c.json({ error: 'Missing document key' }, 400);
    }

    // Only keys the server itself minted for a document slot are servable here.
    if (parseAttachmentKey(key)?.kind !== 'document') {
      return c.json({ error: 'Document not found' }, 404);
    }

    if (!(await canAccessMediaKey(c, key))) {
      return c.json({ error: 'Document not found' }, 404);
    }

    const documentAccess = c.env.DB ? await postKeyMediaAllowed(c, key) : { allowed: true, public: true };
    if (!documentAccess.allowed) {
      return c.json({ error: 'Document not found' }, 404);
    }
    const documentCacheControl = mediaCacheControl(documentAccess.public);

    // Rate limit: 60 requests per minute per IP
    const clientIp = getClientIp(c.req.raw);
    if (!(await checkRateLimit(c.env.CACHE, `doc:${clientIp}`, { maxRequests: 60, windowSeconds: 60 }))) {
      return c.json({ error: 'Rate limit exceeded' }, 429);
    }

    if (!c.env.BUCKET) {
      return c.json({ error: 'Storage not available' }, 500);
    }

    const object = await c.env.BUCKET.get(key);

    if (!object) {
      return c.json({ error: 'Document not found' }, 404);
    }

    // Preserve inline PDF viewing and partial-content support. Other document
    // attachments always download as opaque bytes.
    if (key.toLowerCase().endsWith('.pdf')) {
      const response = await handleRangeRequest(c, key, object, 'application/pdf');
      if (!documentAccess.public) response.headers.set('Cache-Control', 'private, no-store');
      return response;
    }

    return new Response(object.body, {
      headers: {
        ...MEDIA_SECURITY_HEADERS,
        'Content-Type': 'application/octet-stream',
        'Cache-Control': documentCacheControl,
        // Must win over MEDIA_SECURITY_HEADERS' inline default: arbitrary
        // document bytes are always a download.
        'Content-Disposition': `attachment; filename="${key.split('/').pop() || 'download.bin'}"`,
      },
    });
  } catch (error: unknown) {
    console.error('Document proxy error:', error);
    return c.json({ error: 'Failed to fetch document' }, 500);
  }
});

// GET /api/zip/:postId - serve ZIP files from R2.
// An optional ?v=<versionId> selects the archived release from game_versions
// instead of the original payload (zip-executor and its SW send that query).
media.get('/zip/:postId', async (c) => {
  try {
    const postId = c.req.param('postId');

    if (!postId) {
      return c.json({ error: 'Missing post ID' }, 400);
    }

    // Rate limit: 60 requests per minute per IP
    const clientIp = getClientIp(c.req.raw);
    if (!(await checkRateLimit(c.env.CACHE, `zip:${clientIp}`, { maxRequests: 60, windowSeconds: 60 }))) {
      return c.json({ error: 'Rate limit exceeded' }, 429);
    }

    if (!c.env.BUCKET) {
      return c.json({ error: 'Storage not available' }, 500);
    }

    const resolved = await resolveVersionPayloadKey(c.env.DB, postId, c.req.query('v'));
    if (!resolved.ok) {
      return c.json({ error: resolved.status === 500 ? 'Database not available' : 'ZIP not found' }, resolved.status);
    }
    // No ?v= means "play the current release", not "play the first upload".
    const objectKey = resolved.key ?? (await resolveLatestGamePayloadKey(c.env.DB, postId)) ?? `zip/${postId}.zip`;

    if (!(await canAccessMediaKey(c, objectKey))) {
      return c.json({ error: 'ZIP not found' }, 404);
    }

    const zipAccess = c.env.DB ? await postMediaAllowed(c, postId) : { allowed: true, public: true };
    if (!zipAccess.allowed) {
      return c.json({ error: 'ZIP not found' }, 404);
    }

    const object = await c.env.BUCKET.get(objectKey);

    if (!object) {
      return c.json({ error: 'ZIP not found' }, 404);
    }

    // Return the ZIP with proper headers (validate origin)
    const zipOrigin = c.req.header('Origin') || '';
    const zipAllowed = zipOrigin !== '' && isAllowedOrigin(zipOrigin, c.env);
    return new Response(object.body, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Length': String(object.size),
        'Cache-Control': mediaCacheControl(zipAccess.public),
        'Access-Control-Allow-Origin': zipAllowed ? zipOrigin : 'https://flaxia.app',
        'Access-Control-Allow-Credentials': 'true',
        ...MEDIA_SECURITY_HEADERS,
      },
    });
  } catch (error: unknown) {
    console.error('ZIP proxy error:', error);
    return c.json({ error: 'Failed to fetch ZIP' }, 500);
  }
});

// GET /api/wvfs-zip/:postId/* - redirect to sandbox.flaxia.app
media.get('/wvfs-zip/:postId/*', async (c) => {
  // The sandbox origin resolves keys without a session, so this same-origin
  // alias must not forward private/direct, hidden or draft posts either.
  const postId = c.req.param('postId');
  if (postId && c.env.DB) {
    const visible = (await c.env.DB.prepare(
      `SELECT 1 FROM posts
       WHERE id = ? AND hidden = 0 AND status = 'published'
         AND (visibility IN ('public', 'unlisted') OR visibility IS NULL)`,
    )
      .bind(postId)
      .first()) as unknown;
    if (!visible) {
      // Ads resolve on the sandbox origin independently (active = 1).
      const ad = (await c.env.DB.prepare("SELECT 1 FROM ads WHERE id = ? AND payload_type = 'zip' AND active = 1")
        .bind(postId)
        .first()) as unknown;
      if (!ad) {
        return c.json({ error: 'Not found' }, 404);
      }
    }
  }
  // 302: a later visibility change must not linger as a cached redirect.
  return c.redirect(`https://sandbox.flaxia.app${c.req.path}`, 302);
});

// GET /api/thumbnail/:id - serve thumbnail images from R2 (posts)
media.get('/thumbnail/:id', async (c) => {
  try {
    const postId = c.req.param('id');

    if (!postId) {
      return c.json({ error: 'Missing post ID' }, 400);
    }

    if (!c.env.DB) {
      return c.json({ error: 'Database not available' }, 500);
    }

    if (!c.env.BUCKET) {
      return c.json({ error: 'Storage not available' }, 500);
    }

    // First try to get from posts table
    let post = (await c.env.DB.prepare('SELECT thumbnail_key, user_id, hidden, status FROM posts WHERE id = ?')
      .bind(postId)
      .first()) as Record<string, unknown> | null;
    const isPostRow = Boolean(post && post.thumbnail_key);

    // If not found in posts, try ads table
    if (!post || !post.thumbnail_key) {
      const ad = (await c.env.DB.prepare('SELECT thumbnail_key FROM ads WHERE id = ?').bind(postId).first()) as Record<
        string,
        unknown
      > | null;

      if (!ad || !ad.thumbnail_key) {
        return c.json({ error: 'Thumbnail not found' }, 404);
      }

      post = ad;
    }

    // Hidden, unpublished and non-public posts keep their thumbnail for the
    // owner/admins (plus followers or mentioned users) only.
    const thumbnailAccess = isPostRow ? await postMediaAllowed(c, postId) : { allowed: true, public: true };
    if (!thumbnailAccess.allowed) {
      return c.json({ error: 'Thumbnail not found' }, 404);
    }
    const thumbnailCacheControl = mediaCacheControl(thumbnailAccess.public);

    // Get thumbnail object from R2
    const thumbKey = post.thumbnail_key as string;
    if (await isKeyBlocked(c.env.CACHE, thumbKey, c.env.DB)) {
      return c.json({ error: 'Thumbnail not found' }, 404);
    }
    const object = await c.env.BUCKET.get(thumbKey);

    if (!object) {
      return c.json({ error: 'Thumbnail file not found' }, 404);
    }

    // Determine content type based on file extension
    let contentType = 'image/jpeg'; // default
    const key = thumbKey;
    const extension = key.split('.').pop()?.toLowerCase();

    switch (extension) {
      case 'jpg':
      case 'jpeg':
        contentType = 'image/jpeg';
        break;
      case 'png':
        contentType = 'image/png';
        break;
      case 'gif':
        contentType = 'image/gif';
        break;
    }

    // #132: ETag revalidation so a repaired thumbnail replaces the bad
    // bytes as soon as caches revalidate, instead of lingering to max-age.
    const etag = object.httpEtag ? `"${object.httpEtag}"` : `W/"${object.size}-${thumbKey.length}"`;
    if (c.req.header('If-None-Match') === etag) {
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, 'Cache-Control': thumbnailCacheControl },
      });
    }

    // Stream the thumbnail with proper headers
    return new Response(object.body, {
      headers: {
        'Content-Type': contentType,
        'Cache-Control': thumbnailCacheControl,
        ETag: etag,
        'Access-Control-Allow-Origin': 'https://flaxia.app',
        ...MEDIA_SECURITY_HEADERS,
      },
    });
  } catch (error: unknown) {
    console.error('Thumbnail proxy error:', error);
    return c.json({ error: 'Failed to fetch thumbnail' }, 500);
  }
});

// GET /api/swf/:postId - serve SWF files from R2
media.get('/swf/:postId', async (c) => {
  try {
    const postId = c.req.param('postId');

    if (!postId) {
      return c.json({ error: 'Missing post ID' }, 400);
    }

    // Rate limit: 60 requests per minute per IP
    const clientIp = getClientIp(c.req.raw);
    if (!(await checkRateLimit(c.env.CACHE, `swf:${clientIp}`, { maxRequests: 60, windowSeconds: 60 }))) {
      return c.json({ error: 'Rate limit exceeded' }, 429);
    }

    if (!c.env.BUCKET) {
      return c.json({ error: 'Storage not available' }, 500);
    }

    // SWF key
    const publicKey = `swf/${postId}.swf`;

    if (!(await canAccessMediaKey(c, publicKey))) {
      return c.json({ error: 'SWF not found' }, 404);
    }

    const swfAccess = c.env.DB ? await postMediaAllowed(c, postId) : { allowed: true, public: true };
    if (!swfAccess.allowed) {
      return c.json({ error: 'SWF not found' }, 404);
    }

    const object = await c.env.BUCKET.get(publicKey);

    if (!object) {
      return c.json({ error: 'SWF not found' }, 404);
    }

    // Return the SWF with proper headers (validate origin)
    const swfOrigin = c.req.header('Origin') || '';
    const swfAllowed = swfOrigin !== '' && isAllowedOrigin(swfOrigin, c.env);
    return new Response(object.body, {
      headers: {
        'Content-Type': 'application/x-shockwave-flash',
        'Content-Length': String(object.size),
        'Cache-Control': mediaCacheControl(swfAccess.public),
        'Access-Control-Allow-Origin': swfAllowed ? swfOrigin : 'https://flaxia.app',
        'Access-Control-Allow-Credentials': 'true',
        ...MEDIA_SECURITY_HEADERS,
      },
    });
  } catch (error: unknown) {
    console.error('SWF proxy error:', error);
    return c.json({ error: 'Failed to fetch SWF' }, 500);
  }
});

export default media;
