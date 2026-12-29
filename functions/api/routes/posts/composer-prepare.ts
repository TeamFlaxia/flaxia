import { Hono } from 'hono';
import { type AttachmentKind, buildAttachmentKey, kindFromUpload } from '../../../lib/attachments';
import { requireAuth } from '../../helpers';
import { type Bindings, bindingsFromContext, type Variables } from '../../types';
import { parseVisibility, resolveAttachmentLimit } from './helpers.ts';

export const composerPrepare = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// Step 1 — POST /api/posts/prepare (protected)
composerPrepare.post('/posts/prepare', requireAuth, async (c) => {
  try {
    const env = bindingsFromContext(c);
    const body = (await c.req.json()) as {
      filename?: string;
      files?: Array<{ filename?: string; contentType?: string }>;
      pollImage?: { filename?: string; contentType?: string } | null;
      visibility?: string;
    };
    const { filename, files } = body;
    const visibility = parseVisibility(body.visibility);
    if (!visibility) return c.json({ error: 'Invalid visibility' }, 422);

    // Poll images occupy an attachment slot (gif/{postId}/{position}.{ext}).
    let pollImageFilename: string | undefined;
    let pollImageContentType: string | undefined;
    if (body.pollImage !== undefined && body.pollImage !== null) {
      if (typeof body.pollImage !== 'object') {
        return c.json({ error: 'Invalid poll image' }, 400);
      }
      pollImageFilename = body.pollImage.filename;
      pollImageContentType = body.pollImage.contentType;
      if (typeof pollImageFilename !== 'string' || !pollImageFilename) {
        return c.json({ error: 'Missing filename' }, 400);
      }
      if (kindFromUpload(pollImageFilename, pollImageContentType) !== 'image') {
        return c.json({ error: 'Poll image must be an image file' }, 400);
      }
    }

    const origin = new URL(c.req.url).origin;

    // Multi-media attachments (image/audio/video only, plan-dependent max, no html/swf/zip)
    if (Array.isArray(files)) {
      if (!env.DB) return c.json({ error: 'Database not available' }, 500);
      const maxAttachments = await resolveAttachmentLimit(env, c.get('user')?.id || '');
      const totalFiles = files.length + (pollImageFilename ? 1 : 0);
      if (totalFiles === 0 || totalFiles > maxAttachments) {
        return c.json({ error: `Attachments must be 1-${maxAttachments} files` }, 400);
      }

      const postId = crypto.randomUUID();
      const uploads: Array<{ key: string; uploadUrl: string; kind: AttachmentKind }> = [];
      for (const file of files) {
        const name = file?.filename;
        if (typeof name !== 'string' || !name) {
          return c.json({ error: 'Missing filename' }, 400);
        }
        const kind = kindFromUpload(name, file.contentType);
        if (!kind) {
          return c.json({ error: 'Only image, audio, video, and PDF files are allowed' }, 400);
        }
        const key = buildAttachmentKey(postId, uploads.length + 1, name, file.contentType);
        if (!key) return c.json({ error: 'Invalid filename' }, 400);
        uploads.push({
          key,
          uploadUrl: `${origin}/api/upload/${key}`,
          kind,
        });
      }

      let pollImageKey: string | undefined;
      if (pollImageFilename) {
        const key = buildAttachmentKey(postId, uploads.length + 1, pollImageFilename, pollImageContentType);
        if (!key) return c.json({ error: 'Invalid filename' }, 400);
        pollImageKey = key;
      }

      const result = await env.DB.prepare(
        `INSERT INTO posts (id, user_id, username, text, hashtags, visibility, engagement_hotness, status)
         VALUES (?, ?, ?, ?, ?, ?, 1.0, 'pending')`,
      )
        .bind(postId, c.get('user')?.id || '', c.get('user')?.username || 'anonymous', '', '[]', visibility)
        .run();

      if (!result.success) {
        return c.json({ error: 'Failed to create pending post' }, 500);
      }

      return c.json({
        postId,
        uploads,
        ...(pollImageKey
          ? {
              pollImageKey,
              pollImageUploadUrl: `${origin}/api/upload/${pollImageKey}`,
            }
          : {}),
      });
    }

    if (!filename && !pollImageFilename) {
      return c.json({ error: 'Missing filename' }, 400);
    }

    const postId = crypto.randomUUID();
    let pollImageKey: string | undefined;
    if (pollImageFilename) {
      if (!env.DB) return c.json({ error: 'Database not available' }, 500);
      const maxAttachments = await resolveAttachmentLimit(env, c.get('user')?.id || '');
      if (maxAttachments < 1) {
        return c.json({ error: `Attachments must be 1-${maxAttachments} files` }, 400);
      }
      const key = buildAttachmentKey(postId, 1, pollImageFilename, pollImageContentType);
      if (!key) return c.json({ error: 'Invalid filename' }, 400);
      pollImageKey = key;
    }
    const pollImageFields = pollImageKey
      ? { pollImageKey, pollImageUploadUrl: `${origin}/api/upload/${pollImageKey}` }
      : {};

    // Poll-image-only request without a legacy single file: reserve the post
    // row and return the slot the client should upload to.
    if (!filename) {
      if (!env.DB) return c.json({ error: 'Database not available' }, 500);
      const result = await env.DB.prepare(`
        INSERT INTO posts (id, user_id, username, text, hashtags, visibility, engagement_hotness, status)
        VALUES (?, ?, ?, ?, ?, ?, 1.0, 'pending')
      `)
        .bind(postId, c.get('user')?.id || '', c.get('user')?.username || 'anonymous', '', '[]', visibility)
        .run();

      if (!result.success) {
        return c.json({ error: 'Failed to create pending post' }, 500);
      }

      return c.json({ postId, uploads: [], ...pollImageFields });
    }

    const name = filename.toLowerCase();
    const ext = name.match(/\.(\w+)$/)?.[1];

    let storageKey: string;
    let keyColumn: string;
    let responseType: 'gif' | 'zip' | 'swf';

    // SWF files
    if (name.endsWith('.swf') || ext === 'swf') {
      storageKey = `swf/${postId}.swf`;
      keyColumn = 'swf_key';
      responseType = 'swf';
    }
    // ZIP files
    else if (name.endsWith('.zip')) {
      storageKey = `zip/${postId}.zip`;
      keyColumn = 'payload_key';
      responseType = 'zip';
    }
    // HTML files
    else if (name.endsWith('.html') || name.endsWith('.htm')) {
      storageKey = `html/${postId}.html`;
      keyColumn = 'payload_key';
      responseType = 'zip';
    }
    // Audio files by extension
    else if (ext && ['mp3', 'wav', 'ogg', 'm4a', 'webm'].includes(ext)) {
      const extMap: Record<string, string> = { mp3: '.mp3', wav: '.wav', ogg: '.ogg', m4a: '.m4a', webm: '.webm' };
      storageKey = `audio/${postId}${extMap[ext]}`;
      keyColumn = 'gif_key';
      responseType = 'gif';
    }
    // Video files by extension
    else if (ext && ['mp4', 'webm', 'mov'].includes(ext)) {
      const extMap: Record<string, string> = { mp4: '.mp4', webm: '.webm', mov: '.mov' };
      storageKey = `video/${postId}${extMap[ext]}`;
      keyColumn = 'gif_key';
      responseType = 'gif';
    }
    // Image files by extension
    else if (ext && ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(ext)) {
      const extMap: Record<string, string> = {
        png: '.png',
        jpg: '.jpg',
        jpeg: '.jpg',
        gif: '.gif',
        webp: '.webp',
        svg: '.svg',
        bmp: '.bmp',
        ico: '.ico',
      };
      storageKey = `gif/${postId}${extMap[ext]}`;
      keyColumn = 'gif_key';
      responseType = 'gif';
    }
    // Fallback: store as generic payload with original extension
    else {
      const safeExt = ext ? `.${ext}` : '';
      storageKey = `payload/${postId}${safeExt}`;
      keyColumn = 'payload_key';
      responseType = 'zip';
    }

    if (!env.DB) {
      return c.json({ error: 'Database not available' }, 500);
    }

    const result = await env.DB.prepare(`
      INSERT INTO posts (id, user_id, username, text, hashtags, ${keyColumn}, visibility, engagement_hotness, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1.0, 'pending')
    `)
      .bind(postId, c.get('user')?.id || '', c.get('user')?.username || 'anonymous', '', '[]', storageKey, visibility)
      .run();

    if (!result.success) {
      return c.json({ error: 'Failed to create pending post' }, 500);
    }

    const uploadUrl = `${origin}/api/upload/${storageKey}`;
    const resp: Record<string, unknown> = { postId };

    if (responseType === 'zip') {
      resp.zipUploadUrl = uploadUrl;
      resp.zipKey = storageKey;
    } else if (responseType === 'swf') {
      resp.swfUploadUrl = uploadUrl;
      resp.swfKey = storageKey;
    } else {
      resp.gifUploadUrl = uploadUrl;
      resp.gifKey = storageKey;
    }

    return c.json({ ...resp, ...pollImageFields });
  } catch (error: unknown) {
    console.error('Prepare post error:', error);
    return c.json({ error: 'Internal server error' }, 500);
  }
});
