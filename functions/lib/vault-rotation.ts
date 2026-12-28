// Vault key rotation helpers shared by PUT /vault/keys and
// POST /vault/keys/revoke-device.
//
// Both handlers rotate VK atomically; Theia sessions are re-wrapped from a
// client-supplied complete inventory exactly like vault items, guarded in SQL
// so a stale or partial inventory cannot advance vk_version.
import { isValidTheiaSessionKeyInventory, type TheiaSessionKeyInventoryEntry } from '../../shared/theia-sync.ts';
import { isValidVaultItemId, isValidWrappedKey } from '../../shared/vault/primitives.ts';

export interface VaultRotationItemKey {
  item_id: string;
  item_key_wrapped: string;
  item_key_wrapped_before: string;
}

export interface VaultEnvelopeWrite {
  salt: string;
  recovery_salt: string;
  kdf_params: unknown;
  wrapped_vk: string;
  recovery_blob: string;
}

export function parseTheiaSessionKeys(value: unknown): TheiaSessionKeyInventoryEntry[] | null {
  if (!isValidTheiaSessionKeyInventory(value)) return null;
  return value;
}

export async function readTheiaSessionIds(db: D1Database, userId: string): Promise<string[]> {
  const result = await db.prepare('SELECT id FROM theia_sessions WHERE user_id = ?').bind(userId).all<{ id: string }>();
  return (result.results ?? []).map((session) => session.id);
}

export function sameIdInventory(existing: string[], submitted: string[]): boolean {
  return existing.length === submitted.length && existing.every((id) => submitted.includes(id));
}

/** Validate the client-supplied complete item-key inventory for revocation. */
export function parseRotationItemKeys(value: unknown, maxItems: number): VaultRotationItemKey[] | null {
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const items: VaultRotationItemKey[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    const candidate = item as {
      item_id?: unknown;
      item_key_wrapped?: unknown;
      item_key_wrapped_before?: unknown;
    };
    const rawItemId = candidate.item_id;
    const rawWrapped = candidate.item_key_wrapped;
    const rawWrappedBefore = candidate.item_key_wrapped_before;
    if (!isValidVaultItemId(rawItemId) || !isValidWrappedKey(rawWrapped) || !isValidWrappedKey(rawWrappedBefore)) {
      return null;
    }
    const itemId = rawItemId as string;
    const wrapped = rawWrapped as string;
    const wrappedBefore = rawWrappedBefore as string;
    if (seen.has(itemId)) return null;
    seen.add(itemId);
    items.push({ item_id: itemId, item_key_wrapped: wrapped, item_key_wrapped_before: wrappedBefore });
  }
  return items;
}

function theiaInventorySnapshot(theiaKeys: TheiaSessionKeyInventoryEntry[]): string {
  return JSON.stringify(
    theiaKeys.map((entry) => ({ id: entry.id, item_key_wrapped_before: entry.item_key_wrapped_before })),
  );
}

function theiaRotationStatements(
  db: D1Database,
  userId: string,
  version: number,
  theiaKeys: TheiaSessionKeyInventoryEntry[],
  wrappedVk: string,
): D1PreparedStatement[] {
  return theiaKeys.map((session) =>
    db
      .prepare(
        `UPDATE theia_sessions SET item_key_wrapped = ?, vk_version = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE user_id = ? AND id = ? AND item_key_wrapped = ? AND vk_version = ?
           AND EXISTS (
             SELECT 1 FROM vault_keys WHERE user_id = ? AND vk_version = ? AND wrapped_vk = ?
           )`,
      )
      .bind(
        session.item_key_wrapped,
        version + 1,
        userId,
        session.id,
        session.item_key_wrapped_before,
        version,
        userId,
        version + 1,
        wrappedVk,
      ),
  );
}

/** PUT /vault/keys — advance VK version and re-wrap Theia sessions atomically. */
export function buildVaultKeyUpdateStatements(
  db: D1Database,
  userId: string,
  version: number,
  envelope: VaultEnvelopeWrite,
  theiaKeys: TheiaSessionKeyInventoryEntry[],
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE vault_keys
         SET salt = ?, recovery_salt = ?, kdf_params = ?, wrapped_vk = ?, recovery_blob = ?,
             vk_version = vk_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE user_id = ? AND vk_version = ?
           AND (SELECT COUNT(*) FROM theia_sessions WHERE user_id = ?) = ?
           AND NOT EXISTS (
             SELECT 1 FROM theia_sessions AS current_session
             WHERE current_session.user_id = ?
               AND NOT EXISTS (
                 SELECT 1 FROM json_each(?) AS requested_session
                 WHERE json_extract(requested_session.value, '$.id') = current_session.id
                   AND json_extract(requested_session.value, '$.item_key_wrapped_before') = current_session.item_key_wrapped
                   AND current_session.vk_version = ?
               )
           )`,
      )
      .bind(
        envelope.salt,
        envelope.recovery_salt,
        JSON.stringify(envelope.kdf_params),
        envelope.wrapped_vk,
        envelope.recovery_blob,
        userId,
        version,
        userId,
        theiaKeys.length,
        userId,
        theiaInventorySnapshot(theiaKeys),
        version,
      ),
    db
      .prepare(
        `UPDATE vault_items SET vk_version = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE user_id = ? AND vk_version = ?
           AND EXISTS (SELECT 1 FROM vault_keys WHERE user_id = ? AND vk_version = ?)`,
      )
      .bind(version + 1, userId, version, userId, version + 1),
  ];
  statements.push(...theiaRotationStatements(db, userId, version, theiaKeys, envelope.wrapped_vk));
  return statements;
}

/** POST /vault/keys/revoke-device — rotate VK, re-wrap items/sessions, drop device. */
export function buildRevokeDeviceStatements(
  db: D1Database,
  input: {
    userId: string;
    version: number;
    salt: string;
    recoverySalt: string;
    kdfParams: unknown;
    wrappedVk: string;
    recoveryBlob: string;
    deviceId: string;
    currentDeviceId: string;
    itemKeys: VaultRotationItemKey[];
    theiaKeys: TheiaSessionKeyInventoryEntry[];
  },
): D1PreparedStatement[] {
  const { userId, version, wrappedVk } = input;
  const itemInventorySnapshot = JSON.stringify(
    input.itemKeys.map((item) => ({
      item_id: item.item_id,
      item_key_wrapped_before: item.item_key_wrapped_before,
    })),
  );
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE vault_keys
         SET salt = ?, recovery_salt = ?, kdf_params = ?, wrapped_vk = ?, recovery_blob = ?,
             vk_version = vk_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE user_id = ? AND vk_version = ?
           AND EXISTS (SELECT 1 FROM device_keys WHERE user_id = ? AND id = ?)
           AND (SELECT COUNT(*) FROM vault_items WHERE user_id = ?) = ?
           AND NOT EXISTS (
             SELECT 1 FROM vault_items AS current_item
             WHERE current_item.user_id = ?
               AND NOT EXISTS (
                 SELECT 1 FROM json_each(?) AS requested_item
                 WHERE json_extract(requested_item.value, '$.item_id') = current_item.id
                   AND json_extract(requested_item.value, '$.item_key_wrapped_before') = current_item.item_key_wrapped
                   AND current_item.vk_version = ?
               )
           )
           AND (SELECT COUNT(*) FROM theia_sessions WHERE user_id = ?) = ?
           AND NOT EXISTS (
             SELECT 1 FROM theia_sessions AS current_session
             WHERE current_session.user_id = ?
               AND NOT EXISTS (
                 SELECT 1 FROM json_each(?) AS requested_session
                 WHERE json_extract(requested_session.value, '$.id') = current_session.id
                   AND json_extract(requested_session.value, '$.item_key_wrapped_before') = current_session.item_key_wrapped
                   AND current_session.vk_version = ?
               )
           )`,
      )
      .bind(
        input.salt,
        input.recoverySalt,
        JSON.stringify(input.kdfParams),
        wrappedVk,
        input.recoveryBlob,
        userId,
        version,
        userId,
        input.deviceId,
        userId,
        input.itemKeys.length,
        userId,
        itemInventorySnapshot,
        version,
        userId,
        input.theiaKeys.length,
        userId,
        theiaInventorySnapshot(input.theiaKeys),
        version,
      ),
  ];
  for (const item of input.itemKeys)
    statements.push(
      db
        .prepare(
          `UPDATE vault_items SET item_key_wrapped = ?, vk_version = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE user_id = ? AND id = ? AND item_key_wrapped = ? AND vk_version = ?
             AND EXISTS (
               SELECT 1 FROM vault_keys WHERE user_id = ? AND vk_version = ? AND wrapped_vk = ?
             )`,
        )
        .bind(
          item.item_key_wrapped,
          version + 1,
          userId,
          item.item_id,
          item.item_key_wrapped_before,
          version,
          userId,
          version + 1,
          wrappedVk,
        ),
    );
  statements.push(...theiaRotationStatements(db, userId, version, input.theiaKeys, wrappedVk));
  statements.push(
    db
      .prepare(
        `DELETE FROM device_keys
         WHERE user_id = ? AND id <> ?
           AND EXISTS (
             SELECT 1 FROM vault_keys WHERE user_id = ? AND vk_version = ? AND wrapped_vk = ?
           )
           AND EXISTS (SELECT 1 FROM device_keys WHERE user_id = ? AND id = ?)`,
      )
      .bind(userId, input.currentDeviceId, userId, version + 1, wrappedVk, userId, input.deviceId),
  );
  return statements;
}
