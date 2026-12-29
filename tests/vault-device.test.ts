// Per-device wrapped-VK version binding (docs/e2ee.md).
//
// A device record remembers the vk_version its wrapped VK belongs to. After
// another device rotates VK, auto-unlock must refuse the stale wrap (and a
// legacy record without a version counts as stale) so the UI falls back to the
// password path. These tests use an in-memory IndexedDB and a fetch stub, so
// they need no dev server.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { encodeB64, generateVaultKey } from '../shared/vault/primitives.ts';
import {
  clearStoredDeviceVaultKey,
  createDevice,
  getDevice,
  saveVaultKeyForDevice,
  unlockWithDevice,
} from '../src/lib/vault/device.ts';
import { getVaultKey, getVaultKeyVersion, lockVault, tryDeviceUnlock } from '../src/lib/vault/session.ts';

const CURRENT_DEVICE_KEY = 'flaxia.current_device_id';
const storedDevices = new Map<string, unknown>();

function requestFor<T>(value: () => T): { result?: T; onsuccess?: () => void; onerror?: () => void } {
  const request: { result?: T; onsuccess?: () => void; onerror?: () => void } = {};
  queueMicrotask(() => {
    request.result = value();
    request.onsuccess?.();
  });
  return request;
}

const memoryIndexedDb = {
  open: () => {
    const request: { result?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
    queueMicrotask(() => {
      request.result = {
        objectStoreNames: { contains: () => true },
        transaction: () => ({
          objectStore: () => ({
            get: (id: string) => requestFor(() => storedDevices.get(id)),
            put: (device: { id: string }) =>
              requestFor(() => {
                storedDevices.set(device.id, device);
                return device.id;
              }),
            delete: (id: string) =>
              requestFor(() => {
                storedDevices.delete(id);
                return undefined;
              }),
          }),
          close: () => {},
        }),
        close: () => {},
      };
      request.onsuccess?.();
    });
    return request;
  },
} as unknown as IDBFactory;

const localStorageValues = new Map<string, string>();
const memoryLocalStorage = {
  getItem: (key: string) => localStorageValues.get(key) ?? null,
  setItem: (key: string, value: string) => {
    localStorageValues.set(key, value);
  },
  removeItem: (key: string) => {
    localStorageValues.delete(key);
  },
};

const priorIndexedDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
const priorLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const priorFetch = globalThis.fetch;

Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: memoryIndexedDb });
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: memoryLocalStorage });

let priorFetchImpl = priorFetch;

beforeEach(() => {
  storedDevices.clear();
  localStorageValues.clear();
  lockVault();
});

function setCurrentDevice(id: string): void {
  localStorageValues.set(CURRENT_DEVICE_KEY, id);
}

/** Stub the relative vault-keys request that tryDeviceUnlock() talks to. */
function stubVaultKeys(version: number, deviceId: string): void {
  priorFetchImpl = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (raw === '/api/vault/keys') {
      return new Response(
        JSON.stringify({
          enabled: true,
          vk_version: version,
          devices: [{ id: deviceId, label: 'Test', state: 'active', created_at: new Date().toISOString() }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`unexpected fetch: ${raw}`);
  }) as typeof fetch;
}

test('saveVaultKeyForDevice records vkVersion with the wrapped VK', async () => {
  const device = await createDevice('Test browser');
  const vk = generateVaultKey();
  const saved = await saveVaultKeyForDevice(device, vk, 3);
  assert.equal(saved.vkVersion, 3);
  assert.ok(saved.wrappedVk);

  const stored = await getDevice(device.id);
  assert.equal(stored?.vkVersion, 3);
  assert.equal(stored?.wrappedVk, saved.wrappedVk);
  assert.deepEqual(await unlockWithDevice(device.id, 3), vk, 'matching version unwraps the VK');
});

test('clearStoredDeviceVaultKey drops the wrapped VK and version but keeps device identity', async () => {
  const device = await createDevice('Test browser');
  const vk = generateVaultKey();
  const saved = await saveVaultKeyForDevice(device, vk, 2);

  assert.equal(await clearStoredDeviceVaultKey(device.id), true);
  const stored = await getDevice(device.id);
  assert.ok(stored);
  assert.equal(stored.id, saved.id);
  assert.equal(stored.label, saved.label);
  assert.equal(stored.createdAt, saved.createdAt);
  assert.equal(stored.key, saved.key);
  assert.equal(stored.wrappedVk, undefined);
  assert.equal(stored.vkVersion, undefined);

  assert.equal(await clearStoredDeviceVaultKey(device.id), false, 'clearing an empty record is a no-op');
  assert.equal(await clearStoredDeviceVaultKey('missing-device-id'), false);
});

test('unlockWithDevice refuses a version mismatch and drops the stale wrap', async () => {
  const device = await createDevice('Test browser');
  const vk = generateVaultKey();
  await saveVaultKeyForDevice(device, vk, 1);

  assert.equal(await unlockWithDevice(device.id, 2), null, 'a rotated server version must not adopt the old VK');
  const stored = await getDevice(device.id);
  assert.equal(stored?.wrappedVk, undefined, 'the stale wrapped VK is cleared so reloads stop retrying it');
  assert.equal(stored?.vkVersion, undefined);
  assert.equal(await unlockWithDevice(device.id, 1), null, 'the cleared record has nothing left to unlock');
});

test('a legacy device record without vkVersion is treated as a mismatch', async () => {
  const device = await createDevice('Legacy browser');
  const vk = generateVaultKey();
  const saved = await saveVaultKeyForDevice(device, vk, 1);
  // Simulate a pre-version-binding record: wrappedVk present, vkVersion absent.
  storedDevices.set(device.id, {
    id: saved.id,
    label: saved.label,
    createdAt: saved.createdAt,
    key: saved.key,
    wrappedVk: saved.wrappedVk,
  });

  assert.equal(await unlockWithDevice(device.id, 1), null, 'legacy records require a one-time password unlock');
  const stored = await getDevice(device.id);
  assert.equal(stored?.wrappedVk, undefined);
});

test('unlockWithDevice requires an expected version', async () => {
  const device = await createDevice('Test browser');
  const vk = generateVaultKey();
  await saveVaultKeyForDevice(device, vk, 1);
  assert.equal(await unlockWithDevice(device.id), null);
});

test('tryDeviceUnlock rejects a stale device version and accepts a current one', async (t) => {
  const device = await createDevice('Test browser');
  const vk = generateVaultKey();
  await saveVaultKeyForDevice(device, vk, 1);
  setCurrentDevice(device.id);
  stubVaultKeys(2, device.id);
  t.after(() => {
    globalThis.fetch = priorFetchImpl;
  });

  assert.equal(await tryDeviceUnlock(), false, 'stored v1 must not unlock when the server is at v2');
  assert.equal(getVaultKey(), null, 'a stale auto-unlock leaves the session locked');
  assert.equal(getVaultKeyVersion(), null);

  // A password unlock re-saves the fresh VK at the current version.
  const current = await getDevice(device.id);
  assert.ok(current);
  await saveVaultKeyForDevice(current, vk, 2);
  assert.equal(await tryDeviceUnlock(), true);
  assert.deepEqual(getVaultKey(), vk);
  assert.equal(getVaultKeyVersion(), 2);
  assert.ok(encodeB64(getVaultKey() as Uint8Array).length > 0);
});

test('restores globals', () => {
  // Keep this file self-contained for Node's test runner isolation.
  if (priorIndexedDb) Object.defineProperty(globalThis, 'indexedDB', priorIndexedDb);
  else Reflect.deleteProperty(globalThis, 'indexedDB');
  if (priorLocalStorage) Object.defineProperty(globalThis, 'localStorage', priorLocalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
  globalThis.fetch = priorFetch;
});
