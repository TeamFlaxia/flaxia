// ─────────────────────────────────────────────────────────────────────────────
// VENDORED COPY — do not edit by hand.
// Source: flaxia-ads/packages/client-sdk/src/profile/store.ts
// Synced for the privacy-first ads demo. Re-sync from the upstream package.
// Only the local `db.js` import path points at the shim in this directory.
// ─────────────────────────────────────────────────────────────────────────────

import { type FlaxiaDatabase, openFlaxiaDB, type StoredProfileRecord } from '../db.ts';

export const PROFILE_RECORD_KEY = 'current';
export const DEVICE_KEY_RECORD_KEY = 'device-key';
export const LEARNING_ENABLED_RECORD_KEY = 'learningEnabled';

export interface LocalProfile {
  version: number;
  modelId: string;
  data: Int8Array;
  scale: number;
}

/**
 * Portable encrypted export. The profile is re-encrypted with a key derived
 * from the passphrase via PBKDF2-SHA256, independent of the device key.
 */
export interface EncryptedProfileBlob {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

interface ProfilePayload {
  version: number;
  modelId: string;
  scale: number;
  /** Base64 of the Int8Array bytes. */
  data: string;
}

const GCM_IV_BYTES = 12;
const PBKDF2_SALT_BYTES = 16;
const DEFAULT_PBKDF2_ITERATIONS = 100_000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCryptoKey(value: unknown): value is CryptoKey {
  return (
    isRecord(value) &&
    value['type'] === 'secret' &&
    typeof value['algorithm'] === 'object' &&
    value['algorithm'] !== null
  );
}

function encodeProfile(profile: LocalProfile, data: string): ArrayBuffer {
  const payload: ProfilePayload = {
    version: profile.version,
    modelId: profile.modelId,
    scale: profile.scale,
    data,
  };
  return toArrayBuffer(textEncoder.encode(JSON.stringify(payload)));
}

function decodeProfile(buffer: ArrayBuffer): LocalProfile {
  const parsed: unknown = JSON.parse(textDecoder.decode(buffer));
  if (
    !isRecord(parsed) ||
    typeof parsed['version'] !== 'number' ||
    typeof parsed['modelId'] !== 'string' ||
    typeof parsed['scale'] !== 'number' ||
    typeof parsed['data'] !== 'string'
  ) {
    throw new Error('Malformed local profile payload');
  }

  const bytes = base64ToBytes(parsed['data']);
  return {
    version: parsed['version'],
    modelId: parsed['modelId'],
    scale: parsed['scale'],
    data: new Int8Array(bytes),
  };
}

function bufferOf(view: Int8Array): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

async function encryptBytes(key: CryptoKey, plaintext: ArrayBuffer, iv: Uint8Array): Promise<StoredProfileRecord> {
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, key, plaintext);
  return { iv: iv.slice(), ciphertext };
}

async function decryptBytes(key: CryptoKey, record: StoredProfileRecord): Promise<ArrayBuffer> {
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: toArrayBuffer(record.iv) }, key, record.ciphertext);
}

async function derivePassphraseKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(textEncoder.encode(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * On-device profile storage. The AES-GCM key is generated non-extractable and
 * stored as a CryptoKey directly in IndexedDB; the profile itself is only ever
 * persisted as ciphertext.
 */
export class LocalProfileStore {
  private readonly dbPromise: Promise<FlaxiaDatabase>;

  constructor(dbPromise?: Promise<FlaxiaDatabase>) {
    this.dbPromise = dbPromise ?? openFlaxiaDB();
  }

  private async deviceKey(db: FlaxiaDatabase): Promise<CryptoKey> {
    const stored = await db.get('meta', DEVICE_KEY_RECORD_KEY);
    if (isCryptoKey(stored)) return stored;

    const algorithm: AesKeyGenParams = { name: 'AES-GCM', length: 256 };
    const usages: KeyUsage[] = ['encrypt', 'decrypt'];
    const key = await crypto.subtle.generateKey(algorithm, false, usages);
    await db.put('meta', key, DEVICE_KEY_RECORD_KEY);
    return key;
  }

  async save(profile: LocalProfile): Promise<void> {
    const db = await this.dbPromise;
    const key = await this.deviceKey(db);
    const plaintext = encodeProfile(profile, bytesToBase64(bufferOf(profile.data)));
    const record = await encryptBytes(key, plaintext, randomBytes(GCM_IV_BYTES));
    await db.put('profile', record, PROFILE_RECORD_KEY);
  }

  async load(): Promise<LocalProfile | null> {
    const db = await this.dbPromise;
    const record = await db.get('profile', PROFILE_RECORD_KEY);
    if (!record) return null;

    const key = await this.deviceKey(db);
    const plaintext = await decryptBytes(key, record as StoredProfileRecord);
    return decodeProfile(plaintext);
  }

  /** Remove the encrypted profile, the device key and all metadata. */
  async clearAll(): Promise<void> {
    const db = await this.dbPromise;
    await db.clear('profile');
    await db.clear('meta');
  }

  async setLearningEnabled(enabled: boolean): Promise<void> {
    const db = await this.dbPromise;
    await db.put('meta', enabled, LEARNING_ENABLED_RECORD_KEY);
  }

  async isLearningEnabled(): Promise<boolean> {
    const db = await this.dbPromise;
    return (await db.get('meta', LEARNING_ENABLED_RECORD_KEY)) === true;
  }

  /**
   * Export the current profile encrypted with a passphrase-derived key.
   * Throws when there is no profile to export.
   */
  async exportEncrypted(passphrase: string): Promise<string> {
    const profile = await this.load();
    if (!profile) {
      throw new Error('No local profile to export');
    }

    const iterations = DEFAULT_PBKDF2_ITERATIONS;
    const salt = randomBytes(PBKDF2_SALT_BYTES);
    const iv = randomBytes(GCM_IV_BYTES);
    const key = await derivePassphraseKey(passphrase, salt, iterations);
    const record = await encryptBytes(key, encodeProfile(profile, bytesToBase64(bufferOf(profile.data))), iv);

    const blob: EncryptedProfileBlob = {
      v: 1,
      kdf: 'PBKDF2-SHA256',
      iterations,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(record.iv),
      ciphertext: bytesToBase64(new Uint8Array(record.ciphertext)),
    };
    return JSON.stringify(blob);
  }

  /** Decrypt a portable export and persist it under the device key. */
  async importEncrypted(passphrase: string, blob: string | EncryptedProfileBlob): Promise<LocalProfile> {
    const parsed: unknown = typeof blob === 'string' ? JSON.parse(blob) : blob;
    if (
      !isRecord(parsed) ||
      parsed['v'] !== 1 ||
      parsed['kdf'] !== 'PBKDF2-SHA256' ||
      typeof parsed['iterations'] !== 'number' ||
      typeof parsed['salt'] !== 'string' ||
      typeof parsed['iv'] !== 'string' ||
      typeof parsed['ciphertext'] !== 'string'
    ) {
      throw new Error('Malformed encrypted profile export');
    }

    const key = await derivePassphraseKey(passphrase, base64ToBytes(parsed['salt']), parsed['iterations']);
    const plaintext = await decryptBytes(key, {
      iv: base64ToBytes(parsed['iv']),
      ciphertext: toArrayBuffer(base64ToBytes(parsed['ciphertext'])),
    });
    const profile = decodeProfile(plaintext);
    await this.save(profile);
    return profile;
  }

  async close(): Promise<void> {
    (await this.dbPromise).close();
  }
}
