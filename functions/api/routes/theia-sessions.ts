// E2EE cross-device sync for Theia chat threads (docs/theia.md, docs/e2ee.md).
//
// The server stores only opaque, client-encrypted rows: `item_key_wrapped` is
// wrapped under the user's VK and `payload` is AES-GCM ciphertext produced in
// the browser by shared/vault/primitives. Titles and events never appear in
// plaintext columns or requests. Handlers shape-check opaque values and enforce
// ownership + the vk_version optimistic lock; they never decrypt anything.
import { Hono } from 'hono';
import {
  isValidBaseUpdatedAt,
  isValidTheiaThreadId,
  THEIA_SYNC_MAX_ITEM_KEY_CHARS,
  THEIA_SYNC_MAX_PAYLOAD_CHARS,
  THEIA_SYNC_MAX_SESSIONS,
  THEIA_SYNC_MAX_TOTAL_CHARS,
  type TheiaSyncServerRow,
} from '../../../shared/theia-sync.ts';
import { isValidWrappedKey } from '../../../shared/vault/primitives.ts';
import type { Db } from '../../lib/ports/index.ts';
import { requireAuth } from '../helpers';
import { type Bindings, dbFromContext, type Variables } from '../types';

const theiaSessions = new Hono<{ Bindings: Bindings; Variables: Variables }>();

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

async function readVaultVersion(db: Db, userId: string): Promise<number | null> {
  const row = await db
    .prepare('SELECT vk_version FROM vault_keys WHERE user_id = ?')
    .bind(userId)
    .first<{ vk_version: number }>();
  return row ? row.vk_version : null;
}

async function readSession(db: Db, userId: string, id: string): Promise<TheiaSyncServerRow | null> {
  const row = await db
    .prepare(
      `SELECT id, item_key_wrapped, payload, vk_version, created_at, updated_at
     FROM theia_sessions WHERE user_id = ? AND id = ?`,
    )
    .bind(userId, id)
    .first<TheiaSyncServerRow>();
  return row ?? null;
}

// GET /api/theia/sessions — list the signed-in user's encrypted rows.
// ?keys=1 returns only the wrapped item-key inventory (id, item_key_wrapped,
// vk_version) for VK rotation, without transferring ciphertext payloads.
theiaSessions.get('/sessions', requireAuth, async (c) => {
  c.header('Cache-Control', 'no-store');
  const user = c.get('user');
  const db = dbFromContext(c);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  if (c.req.query('keys') === '1') {
    const inventory = await db
      .prepare(
        `SELECT id, item_key_wrapped, vk_version
       FROM theia_sessions WHERE user_id = ? ORDER BY id`,
      )
      .bind(user.id)
      .all<{ id: string; item_key_wrapped: string; vk_version: number }>();
    return c.json({ sessions: inventory.results ?? [] });
  }
  const result = await db
    .prepare(
      `SELECT id, item_key_wrapped, payload, vk_version, created_at, updated_at
     FROM theia_sessions WHERE user_id = ? ORDER BY updated_at DESC, id DESC`,
    )
    .bind(user.id)
    .all<TheiaSyncServerRow>();
  return c.json({ sessions: result.results ?? [] });
});

// GET /api/theia/sessions/:id — one encrypted row, owner only.
theiaSessions.get('/sessions/:id', requireAuth, async (c) => {
  c.header('Cache-Control', 'no-store');
  const user = c.get('user');
  const db = dbFromContext(c);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const id = c.req.param('id') ?? '';
  if (!isValidTheiaThreadId(id)) return c.json({ error: 'Invalid thread id' }, 400);
  const row = await readSession(db, user.id, id);
  if (!row) return c.json({ error: 'Theia session not found' }, 404);
  return c.json({ session: row });
});

// PUT /api/theia/sessions/:id — create or replace an encrypted blob.
// vk_version is an optimistic lock (409 vault_key_changed), and an optional
// base_updated_at rejects writes over a row another device updated later
// (409 conflict; the client resolves and retries). No payload is logged.
theiaSessions.put('/sessions/:id', requireAuth, async (c) => {
  const user = c.get('user');
  const db = dbFromContext(c);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const id = c.req.param('id') ?? '';
  if (!isValidTheiaThreadId(id)) return c.json({ error: 'Invalid thread id' }, 400);

  const parsed = await c.req.json().catch(() => null);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return c.json({ error: 'Invalid Theia session' }, 400);
  }
  const body = parsed as Record<string, unknown>;
  if (
    typeof body.item_key_wrapped !== 'string' ||
    body.item_key_wrapped.length === 0 ||
    body.item_key_wrapped.length > THEIA_SYNC_MAX_ITEM_KEY_CHARS ||
    !isValidWrappedKey(body.item_key_wrapped)
  ) {
    return c.json({ error: 'Invalid wrapped session key' }, 400);
  }
  if (typeof body.payload !== 'string' || body.payload.length === 0) {
    return c.json({ error: 'Invalid encrypted session payload' }, 400);
  }
  if (body.payload.length > THEIA_SYNC_MAX_PAYLOAD_CHARS) {
    return c.json({ error: 'payload_too_large' }, 413);
  }
  if (!isValidWrappedKey(body.payload)) {
    return c.json({ error: 'Invalid encrypted session payload' }, 400);
  }
  if (!Number.isInteger(body.vk_version) || (body.vk_version as number) < 1) {
    return c.json({ error: 'Invalid vault key version' }, 400);
  }
  const vkVersion = body.vk_version as number;
  let baseUpdatedAt: string | null = null;
  if (body.base_updated_at !== undefined && body.base_updated_at !== null) {
    if (!isValidBaseUpdatedAt(body.base_updated_at)) {
      return c.json({ error: 'Invalid base_updated_at' }, 400);
    }
    baseUpdatedAt = body.base_updated_at;
  }

  const currentVersion = await readVaultVersion(db, user.id);
  if (currentVersion === null) return c.json({ error: 'Vault not enabled' }, 404);
  if (currentVersion !== vkVersion) return c.json({ error: 'vault_key_changed' }, 409);

  const existing = await readSession(db, user.id, id);
  if (existing && baseUpdatedAt !== null && existing.updated_at > baseUpdatedAt) {
    return c.json({ error: 'conflict', updated_at: existing.updated_at }, 409);
  }

  const rowChars = body.payload.length + body.item_key_wrapped.length;
  if (!existing) {
    const counts = await db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(length(item_key_wrapped) + length(payload)), 0) AS chars
       FROM theia_sessions WHERE user_id = ?`,
      )
      .bind(user.id)
      .first<{ total: number; chars: number }>();
    if ((counts?.total ?? 0) >= THEIA_SYNC_MAX_SESSIONS) {
      return c.json({ error: 'session_limit_reached' }, 409);
    }
    if ((counts?.chars ?? 0) + rowChars > THEIA_SYNC_MAX_TOTAL_CHARS) {
      return c.json({ error: 'session_storage_limit_reached' }, 409);
    }
  } else {
    const others = await db
      .prepare(
        `SELECT COALESCE(SUM(length(item_key_wrapped) + length(payload)), 0) AS chars
       FROM theia_sessions WHERE user_id = ? AND id <> ?`,
      )
      .bind(user.id, id)
      .first<{ chars: number }>();
    if ((others?.chars ?? 0) + rowChars > THEIA_SYNC_MAX_TOTAL_CHARS) {
      return c.json({ error: 'session_storage_limit_reached' }, 409);
    }
  }

  const saved = await db
    .prepare(
      `INSERT INTO theia_sessions (user_id, id, item_key_wrapped, payload, vk_version)
     SELECT ?, ?, ?, ?, ?
     WHERE EXISTS (SELECT 1 FROM vault_keys WHERE user_id = ? AND vk_version = ?)
     ON CONFLICT(user_id, id) DO UPDATE SET
       item_key_wrapped = excluded.item_key_wrapped,
       payload = excluded.payload,
       vk_version = excluded.vk_version,
       updated_at = ${NOW_SQL}
     WHERE theia_sessions.vk_version = excluded.vk_version
       AND (? IS NULL OR theia_sessions.updated_at <= ?)`,
    )
    .bind(user.id, id, body.item_key_wrapped, body.payload, vkVersion, user.id, vkVersion, baseUpdatedAt, baseUpdatedAt)
    .run();
  if (!saved.success) return c.json({ error: 'Failed to save Theia session' }, 500);
  if (saved.meta.changes === 0) {
    const version = await readVaultVersion(db, user.id);
    if (version === null) return c.json({ error: 'Vault not enabled' }, 404);
    if (version !== vkVersion) return c.json({ error: 'vault_key_changed' }, 409);
    const latest = await readSession(db, user.id, id);
    if (latest && baseUpdatedAt !== null && latest.updated_at > baseUpdatedAt) {
      return c.json({ error: 'conflict', updated_at: latest.updated_at }, 409);
    }
    return c.json({ error: 'vault_key_changed' }, 409);
  }
  const stored = await readSession(db, user.id, id);
  return c.json({ ok: true, id, vk_version: vkVersion, updated_at: stored?.updated_at ?? null });
});

// DELETE /api/theia/sessions/:id?vk_version=… — owner delete, guarded by the
// current vault key version like vault item deletion.
theiaSessions.delete('/sessions/:id', requireAuth, async (c) => {
  const user = c.get('user');
  const db = dbFromContext(c);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const id = c.req.param('id') ?? '';
  if (!isValidTheiaThreadId(id)) return c.json({ error: 'Invalid thread id' }, 400);
  const version = Number(c.req.query('vk_version'));
  if (!Number.isInteger(version) || version < 1) {
    return c.json({ error: 'Invalid vault key version' }, 400);
  }
  const removed = await db
    .prepare(
      `DELETE FROM theia_sessions WHERE user_id = ? AND id = ? AND vk_version = ?
     AND EXISTS (SELECT 1 FROM vault_keys WHERE user_id = ? AND vk_version = ?)`,
    )
    .bind(user.id, id, version, user.id, version)
    .run();
  if (!removed.success) return c.json({ error: 'Failed to delete Theia session' }, 500);
  if (removed.meta.changes === 0) {
    const currentVersion = await readVaultVersion(db, user.id);
    if (currentVersion === null) return c.json({ error: 'Vault not enabled' }, 404);
    if (currentVersion !== version) return c.json({ error: 'vault_key_changed' }, 409);
    return c.json({ error: 'Theia session not found' }, 404);
  }
  return c.json({ ok: true });
});

export default theiaSessions;
