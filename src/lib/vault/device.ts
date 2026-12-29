// Per-device key storage (docs/e2ee.md).
//
// Each device keeps ONE non-extractable AES-GCM key in IndexedDB. Page script
// can ask it to wrap/unwrap VK but can never read the bytes back out, so a
// stolen database dump of IndexedDB yields a key that opens nothing without
// this origin's storage.
//
// VK itself is never persisted raw: it is stored wrapped under this device key,
// which is what makes "reload the page and the vault re-opens" work without a
// password prompt.
import { encodeB64, unwrapVaultKeyWithDevice, wrapVaultKeyForDevice } from '../../../shared/vault/primitives.ts';

const DB_NAME = 'flaxia_vault';
const DB_VERSION = 1;
const STORE_DEVICES = 'devices';
const CURRENT_DEVICE_KEY = 'flaxia.current_device_id';

export interface StoredDevice {
  id: string;
  label: string;
  createdAt: string;
  /** Non-extractable — `extractable` is false by construction. */
  key: CryptoKey;
  /** VK wrapped under `key`; absent until the device has unlocked once. */
  wrappedVk?: string;
  /**
   * `vk_version` of the wrapped VK (docs/e2ee.md). Non-secret metadata: an
   * auto-unlock whose stored version differs from the server's current
   * `vk_version` holds a stale VK (after a rotation) and must be refused.
   */
  vkVersion?: number;
}

function unavailable(detail: string): Error {
  return new Error(`vault device storage unavailable: ${detail}`);
}

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') throw unavailable('IndexedDB is not present in this environment');
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_DEVICES)) db.createObjectStore(STORE_DEVICES, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(unavailable(request.error?.message ?? 'open failed'));
    request.onblocked = () => reject(unavailable('open blocked by another tab'));
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_DEVICES, mode);
      const request = run(tx.objectStore(STORE_DEVICES));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(unavailable(request.error?.message ?? 'request failed'));
      tx.onabort = () => reject(unavailable(tx.error?.message ?? 'transaction aborted'));
    });
  } finally {
    db.close();
  }
}

/** Best-effort human name for the device list, e.g. "Chrome on Linux". */
export function detectDeviceLabel(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Browser';
  const platform = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
      ? 'iOS'
      : /Mac OS X|Macintosh/i.test(ua)
        ? 'macOS'
        : /Windows/i.test(ua)
          ? 'Windows'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'device';
  return `${browser} on ${platform}`;
}

/** 16 random bytes, base64url — the same id shape the server issues. */
export function newDeviceId(): string {
  return encodeB64(crypto.getRandomValues(new Uint8Array(16)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function getCurrentDeviceId(): string | null {
  try {
    return localStorage.getItem(CURRENT_DEVICE_KEY);
  } catch {
    return null; // storage disabled: pairing still works, the id just won't stick
  }
}

function setCurrentDeviceId(id: string): void {
  try {
    localStorage.setItem(CURRENT_DEVICE_KEY, id);
  } catch {
    // Non-fatal: this tab keeps auto-unlocking, a reload asks for the password.
  }
}

function clearCurrentDeviceId(): void {
  try {
    localStorage.removeItem(CURRENT_DEVICE_KEY);
  } catch {
    // Nothing to clean up if storage is unavailable in the first place.
  }
}

export async function createDevice(label = detectDeviceLabel(), id = newDeviceId()): Promise<StoredDevice> {
  const raw = crypto.getRandomValues(new Uint8Array(32)) as Uint8Array<ArrayBuffer>;
  const key = await crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
  raw.fill(0);
  const device: StoredDevice = { id, label, createdAt: new Date().toISOString(), key };
  await withStore<IDBValidKey>('readwrite', (store) => store.put(device));
  setCurrentDeviceId(device.id);
  return device;
}

export async function getDevice(id: string): Promise<StoredDevice | null> {
  const found = await withStore<StoredDevice | undefined>('readonly', (store) => store.get(id));
  return found ?? null;
}

export async function getOrCreateCurrentDevice(label?: string): Promise<StoredDevice> {
  const existingId = getCurrentDeviceId();
  if (existingId) {
    const existing = await getDevice(existingId);
    if (existing) return existing;
  }
  return createDevice(label);
}

/** Persist VK wrapped under this device's key — raw VK never touches storage. */
export async function saveVaultKeyForDevice(
  device: StoredDevice,
  vk: Uint8Array,
  version: number,
): Promise<StoredDevice> {
  const wrappedVk = await wrapVaultKeyForDevice(vk, device.key);
  const updated: StoredDevice = { ...device, wrappedVk, vkVersion: version };
  await withStore<IDBValidKey>('readwrite', (store) => store.put(updated));
  return updated;
}

/**
 * Drop the wrapped VK + its version from this device's stored record while
 * keeping its identity/key/label. Returns false when there is nothing stored
 * to clear (no current device or no wrapped VK).
 */
export async function clearStoredDeviceVaultKey(deviceId?: string): Promise<boolean> {
  const id = deviceId ?? getCurrentDeviceId();
  if (!id) return false;
  const device = await getDevice(id);
  if (!device || (device.wrappedVk === undefined && device.vkVersion === undefined)) return false;
  try {
    const cleared: StoredDevice = { id: device.id, label: device.label, createdAt: device.createdAt, key: device.key };
    await withStore<IDBValidKey>('readwrite', (store) => store.put(cleared));
    return true;
  } catch {
    // Best-effort cleanup; the caller's version check still refuses a stale key.
    return false;
  }
}

/**
 * Auto-unlock on reload. Returns null when this device has never unlocked or
 * when its stored wrapped VK is bound to a different `vk_version` than the
 * server's current one — legacy records without `vkVersion` are mismatches too.
 * A stale wrapped VK is dropped so the password path is the one-time fallback.
 */
export async function unlockWithDevice(deviceId?: string, expectedVersion?: number): Promise<Uint8Array | null> {
  const id = deviceId ?? getCurrentDeviceId();
  if (!id) return null;
  const device = await getDevice(id);
  if (!device?.wrappedVk) return null;
  if (!Number.isInteger(device.vkVersion) || device.vkVersion !== expectedVersion) {
    // Drop the stale wrap (keep the device identity/key) so every reload does
    // not retry a VK that no longer opens current items.
    try {
      await clearStoredDeviceVaultKey(id);
    } catch {
      // Best-effort cleanup; the version check still refuses the stale key.
    }
    return null;
  }
  try {
    return await unwrapVaultKeyWithDevice(device.wrappedVk, device.key);
  } catch {
    // Storage was cleared or replaced while VK was away: the password path is
    // the only remaining way in, which is exactly the intended fallback.
    return null;
  }
}

export async function deleteDevice(id: string): Promise<void> {
  await withStore<undefined>('readwrite', (store) => store.delete(id));
  if (getCurrentDeviceId() === id) clearCurrentDeviceId();
}
