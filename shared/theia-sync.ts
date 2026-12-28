// Shared client/server validation for E2EE Theia thread sync.
//
// The server only ever sees opaque, client-encrypted session rows. These
// constants and validators are the entire server-side "understanding" of that
// data: thread ids, wrapped ciphertext shapes, and bounds. Nothing here can
// interpret or decrypt a payload (docs/theia.md, docs/e2ee.md).

import { isValidWrappedKey } from './vault/primitives.ts';

export const THEIA_SYNC_FORMAT_VERSION = 1;
export const THEIA_SYNC_API_PATH = '/api/theia/sessions';
export const THEIA_SYNC_ID_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;

/** Per-account row cap, independent of the shared vault item cap. */
export const THEIA_SYNC_MAX_SESSIONS = 200;
/** Wrapped item key is tiny; anything larger is malformed. */
export const THEIA_SYNC_MAX_ITEM_KEY_CHARS = 4_096;
/** Encrypted snapshot envelope, base64(iv).base64(ciphertext), in wire chars.
 *  Kept well under D1's ~2 MB maximum row size once the key wrap and row
 *  overhead are included. */
export const THEIA_SYNC_MAX_PAYLOAD_CHARS = 1_000_000;
/** Per-account ciphertext budget (12 rows at the per-row cap, not huge). */
export const THEIA_SYNC_MAX_TOTAL_CHARS = 12_000_000;

export interface TheiaSyncServerRow {
  id: string;
  item_key_wrapped: string;
  payload: string;
  vk_version: number;
  created_at: string;
  updated_at: string;
}

/** One entry in the complete wrapped-key inventory sent with a VK rotation. */
export interface TheiaSessionKeyInventoryEntry {
  id: string;
  item_key_wrapped: string;
  item_key_wrapped_before: string;
}

export function isValidTheiaThreadId(value: unknown): value is string {
  return typeof value === 'string' && THEIA_SYNC_ID_PATTERN.test(value);
}

export function isValidBaseUpdatedAt(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

export function isValidWrappedTheiaKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= THEIA_SYNC_MAX_ITEM_KEY_CHARS &&
    isValidWrappedKey(value)
  );
}

export function isValidTheiaSessionKeyEntry(value: unknown): value is TheiaSessionKeyInventoryEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return (
    isValidTheiaThreadId(entry.id) &&
    isValidWrappedTheiaKey(entry.item_key_wrapped) &&
    isValidWrappedTheiaKey(entry.item_key_wrapped_before)
  );
}

/** Complete Theia session key inventory for a rotation request. */
export function isValidTheiaSessionKeyInventory(value: unknown): value is TheiaSessionKeyInventoryEntry[] {
  if (!Array.isArray(value) || value.length > THEIA_SYNC_MAX_SESSIONS) return false;
  if (!value.every(isValidTheiaSessionKeyEntry)) return false;
  const ids = value.map((entry) => entry.id);
  return new Set(ids).size === ids.length;
}

export function isValidTheiaSyncRow(value: unknown): value is TheiaSyncServerRow {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    isValidTheiaThreadId(row.id) &&
    typeof row.item_key_wrapped === 'string' &&
    row.item_key_wrapped.length <= THEIA_SYNC_MAX_ITEM_KEY_CHARS &&
    isValidWrappedKey(row.item_key_wrapped) &&
    typeof row.payload === 'string' &&
    row.payload.length > 0 &&
    row.payload.length <= THEIA_SYNC_MAX_PAYLOAD_CHARS &&
    isValidWrappedKey(row.payload) &&
    typeof row.vk_version === 'number' &&
    Number.isInteger(row.vk_version) &&
    row.vk_version > 0 &&
    typeof row.created_at === 'string' &&
    row.created_at.length > 0 &&
    typeof row.updated_at === 'string' &&
    row.updated_at.length > 0
  );
}
