// The in-memory vault session (docs/e2ee.md).
//
// VK exists unwrapped ONLY here, for as long as this module says it does:
// never in localStorage, never in a cookie, never in an IDB value, never in a
// response body. At rest it is always wrapped — by the password, by the
// recovery phrase, or by this device's non-extractable key. Every feature that
// needs VK (items, pairing approval, password re-wrap) asks this module, so
// there is exactly one place that decides when the key is alive.
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import {
  createVaultEnvelope,
  decodeB64,
  encodeB64,
  generateVaultKey,
  generateVaultSalt,
  isEnvelopeShapeError,
  isValidRecoveryPhrase,
  normalizeRecoveryPhrase,
  rewrapVaultKeyForPassword,
  rewrapVaultKeyForRecovery,
  unlockVaultWithPassword,
} from '../../../shared/vault/primitives.ts';
import { createSrpProof } from '../auth-srp.ts';
import {
  fetchTheiaSessionKeys,
  fetchVaultItemKeys,
  fetchVaultKeys,
  registerSelfDevice,
  revokeDeviceAndRotate,
  rewrapItemKeyForVaultKey,
} from './client.ts';
import {
  clearStoredDeviceVaultKey,
  createDevice,
  detectDeviceLabel,
  getCurrentDeviceId,
  getDevice,
  getOrCreateCurrentDevice,
  newDeviceId,
  type StoredDevice,
  saveVaultKeyForDevice,
  unlockWithDevice,
} from './device.ts';
import { unwrapVaultKeyForPairing } from './pairing.ts';

export type VaultStatus = 'loading' | 'disabled' | 'locked' | 'unlocked';
export type VaultKeySource = 'password' | 'device' | 'paired' | 'enable' | 'rotation';

export type EnableResult =
  | { ok: true }
  | { ok: false; error: 'proof_failed' | 'already_exists' | 'network' | 'failed' };

/**
 * Unlock outcome. 'wrong' is the ONLY class where the password was wrong — a
 * dead network and an unreadable stored envelope are different situations and
 * must not blame the user's typing. The server learns nothing from this split:
 * all three paths are decided client-side from data it already sent.
 */
export type UnlockResult = 'ok' | 'wrong' | 'network' | 'malformed';

let sessionVk: Uint8Array | null = null;
let sessionVkVersion: number | null = null;
let sessionVkSource: VaultKeySource | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Subscribe to lock/unlock transitions; returns the unsubscribe function. */
export function subscribeVault(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The unwrapped vault key, or null while locked. Never persisted anywhere. */
export function getVaultKey(): Uint8Array | null {
  return sessionVk;
}

/** Version of the in-memory VK, used to reject writes after another device rotates it. */
export function getVaultKeyVersion(): number | null {
  return sessionVkVersion;
}

export function isVaultUnlocked(): boolean {
  return sessionVk !== null;
}

/** How the in-memory VK was obtained (null while locked). */
export function getVaultKeySource(): VaultKeySource | null {
  return sessionVkSource;
}

export function setVaultKey(
  vk: Uint8Array | null,
  version: number | null = null,
  source: VaultKeySource | null = null,
): void {
  sessionVk = vk;
  sessionVkVersion = vk ? version : null;
  sessionVkSource = vk ? source : null;
  notify();
}

/**
 * A password change rewraps the envelope under Auth and advances vk_version
 * (and every item's version). The acting tab still holds the same VK, so keep
 * its optimistic-lock version in step instead of rejecting item writes until
 * the next reload. Locked tabs fetch the fresh version when they unlock.
 */
export async function syncVaultVersionAfterRewrap(): Promise<void> {
  const vk = sessionVk;
  if (!vk) return;
  const initialSource = sessionVkSource;
  const keys = await fetchVaultKeys();
  // A lock (or re-unlock with another key) while the fetch was in flight must
  // win: never resurrect a locked session or save the old VK under a new state.
  if (sessionVk !== vk) return;
  if (!keys?.enabled || !Number.isSafeInteger(keys.vk_version) || (keys.vk_version ?? 0) < 1) return;
  const version = keys.vk_version as number;
  setVaultKey(vk, version, initialSource);
  // Keep the local device record on the new version while holding the same VK,
  // so the next reload still auto-unlocks instead of failing the version check.
  const deviceId = getCurrentDeviceId();
  if (!deviceId) return;
  try {
    const device = await getDevice(deviceId);
    if (sessionVk !== vk) return;
    if (device) await saveVaultKeyForDevice(device, vk, version);
  } catch {
    // Absent/blocked IndexedDB: best-effort only, the session still works.
  }
}

/**
 * A device-held VK that cannot decrypt any current item is stale (for example
 * adopted from a pairing with a stale approver, or saved under a current
 * version by older code). Drop the local wrapped copy and lock this tab; the
 * next write is a password unlock. Only local cache is touched.
 */
export async function recoverFromStaleDeviceKey(): Promise<void> {
  const deviceId = getCurrentDeviceId();
  if (deviceId) {
    try {
      await clearStoredDeviceVaultKey(deviceId);
    } catch {
      // Best-effort cleanup before locking the session.
    }
  }
  lockVault();
}

/** Drop VK from memory only — the device's wrapped copy survives a reload. */
export function lockVault(): void {
  sessionVk = null;
  sessionVkVersion = null;
  sessionVkSource = null;
  notify();
}

/** 24 BIP39 words = 256 bits of entropy, well beyond any password. */
export function generateRecoveryPhrase(): string {
  return generateMnemonic(wordlist, 256);
}

/**
 * Remember VK on this device so a reload reopens the vault without a prompt.
 * `version` is the server's `vk_version` this VK belongs to, stored beside the
 * wrapped VK so a later rotation makes auto-unlock fall back to the password.
 * `deviceId` pins the local record's id — used when the id must match a row
 * the server already knows (enable = self-registration, pairing = QR id).
 * Failures are swallowed: blocked storage costs auto-unlock, not the session.
 */
async function rememberOnThisDevice(vk: Uint8Array, version: number, deviceId?: string): Promise<StoredDevice | null> {
  try {
    const device = deviceId ? await createDevice(detectDeviceLabel(), deviceId) : await getOrCreateCurrentDevice();
    await saveVaultKeyForDevice(device, vk, version);
    return device;
  } catch {
    // Private mode or a blocked storage API: this tab still holds VK, it just
    // has to ask for the password again after a reload.
    return null;
  }
}

/**
 * Create the vault: derive the envelope locally, prove the password once with
 * SRP so the server will accept it, and register THIS device in the same
 * request under a client-chosen id. The id is chosen here so the local record
 * and the server's device_keys row are the same record — Settings can then
 * mark which line of the device list is this screen, and a stolen copy of
 * this device leaves behind a row someone else can revoke.
 */
export async function enableVault(password: string, recoveryPhrase: string): Promise<EnableResult> {
  // Cheap local validation first: a typo'd phrase fails here, before any
  // network round-trip or KDF run. createVaultEnvelope checks it again.
  if (!isValidRecoveryPhrase(normalizeRecoveryPhrase(recoveryPhrase))) return { ok: false, error: 'failed' };

  const proof = await createSrpProof(password);
  if (!proof) return { ok: false, error: 'proof_failed' };

  // Backstop: an out-of-window KDF or unexpected throw classifies as a plain
  // failure instead of escaping into the UI's promise chain.
  const built = await createVaultEnvelope(password, recoveryPhrase).catch(() => null);
  if (!built) return { ok: false, error: 'failed' };
  const { envelope, vk } = built;
  const deviceId = newDeviceId();

  let res: Response;
  try {
    res = await fetch('/api/vault/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        current_srp: proof,
        ...envelope,
        device_id: deviceId,
        device_label: detectDeviceLabel(),
      }),
    });
  } catch {
    return { ok: false, error: 'network' };
  }
  if (res.status === 409) return { ok: false, error: 'already_exists' };
  if (!res.ok) return { ok: false, error: 'failed' };

  await rememberOnThisDevice(vk, 1, deviceId);
  setVaultKey(vk, 1, 'enable');
  return { ok: true };
}

/**
 * Unlock with the account password.
 *
 * Three failures, three labels — because they need different UI:
 *   - 'network'   the envelope never arrived (offline, server down);
 *   - 'malformed' the stored envelope cannot ever open (shape error raised
 *     BEFORE the KDF — never blame the password for a broken row);
 *   - 'wrong'     the KDF ran and GCM refused. That is indistinguishable from
 *     garbage ciphertext by design, so nothing here can oracle the envelope.
 */
export async function unlockVault(password: string): Promise<UnlockResult> {
  const keys = await fetchVaultKeys();
  if (keys === null) return 'network';
  if (
    !keys.enabled ||
    !keys.salt ||
    !keys.kdf_params ||
    !keys.wrapped_vk ||
    !Number.isInteger(keys.vk_version) ||
    (keys.vk_version ?? 0) < 1
  )
    return 'malformed';

  try {
    const vk = await unlockVaultWithPassword(password, {
      salt: keys.salt,
      kdf_params: keys.kdf_params,
      wrapped_vk: keys.wrapped_vk,
    });
    const version = keys.vk_version as number;
    const device = await rememberOnThisDevice(vk, version);
    // Vaults provisioned at signup have no Flaxia device row yet. Register
    // this device on the first password unlock so auto-unlock works later.
    if (device && !keys.devices?.some((entry) => entry.id === device.id && entry.state === 'active')) {
      await registerSelfDevice(device.id, device.label);
    }
    setVaultKey(vk, version, 'password');
    return 'ok';
  } catch (error) {
    return isEnvelopeShapeError(error) ? 'malformed' : 'wrong';
  }
}

/** Auto-unlock on page load via this device's non-extractable key. */
export async function tryDeviceUnlock(): Promise<boolean> {
  const deviceId = getCurrentDeviceId();
  if (!deviceId) return false;
  try {
    const keys = await fetchVaultKeys();
    if (
      !keys?.enabled ||
      !Number.isInteger(keys.vk_version) ||
      (keys.vk_version ?? 0) < 1 ||
      !keys.devices?.some((device) => device.id === deviceId && device.state === 'active')
    )
      return false;
    const vk = await unlockWithDevice(deviceId, keys.vk_version);
    if (!vk) return false;
    setVaultKey(vk, keys.vk_version as number, 'device');
    return true;
  } catch {
    return false;
  }
}

/**
 * Finish a QR pairing: open the approver's handoff blob with OUR ephemeral
 * secret + THEIR published public half (the blob is under X25519+HKDF with the
 * pairing id in the AAD — never under this device's key, which does not exist
 * yet), adopt the pairing's id as this device's id, and keep VK wrapped under
 * the new device key. The caller zeroes the ephemeral secret after this
 * returns; once it is gone the stored blob can never be opened again.
 *
 * Device persistence is best-effort (same policy as rememberOnThisDevice):
 * blocked storage costs auto-unlock after a reload, not this session.
 */
export async function adoptPairedVaultKey(
  wrappedVk: string,
  pairingId: string,
  ephemeralSecret: Uint8Array,
  approvedPubB64: string,
): Promise<boolean> {
  try {
    const approvedPub = decodeB64(approvedPubB64);
    const vk = await unwrapVaultKeyForPairing(wrappedVk, ephemeralSecret, approvedPub, pairingId);
    const keys = await fetchVaultKeys();
    if (
      !keys?.enabled ||
      !Number.isInteger(keys.vk_version) ||
      (keys.vk_version ?? 0) < 1 ||
      !keys.devices?.some((device) => device.id === pairingId && device.state === 'active')
    )
      return false;
    const version = keys.vk_version as number;
    await rememberOnThisDevice(vk, version, pairingId);
    setVaultKey(vk, version, 'paired');
    return true;
  } catch {
    return false;
  }
}

/**
 * Revoke a device and rotate VK. The caller must already hold VK (the settings
 * UI only shows this on an unlocked device); every vault item key and every
 * Theia session key is re-wrapped under the new VK before the server swaps the
 * envelope and deletes the row atomically. Payloads are never rewritten, and a
 * missing key inventory aborts rather than orphaning rows at the old version.
 */
export async function revokeDeviceWithRotation(
  deviceId: string,
  password: string,
  recoveryPhrase: string,
): Promise<boolean> {
  const currentVk = getVaultKey();
  const keys = await fetchVaultKeys();
  if (
    !currentVk ||
    !keys?.enabled ||
    !keys.vk_version ||
    !keys.recovery_salt ||
    !keys.recovery_blob ||
    !keys.kdf_params
  )
    return false;
  const currentDeviceId = getCurrentDeviceId();
  if (!currentDeviceId || currentDeviceId === deviceId) return false;

  const proof = await createSrpProof(password);
  if (!proof) return false;

  const [items, sessions] = await Promise.all([fetchVaultItemKeys(), fetchTheiaSessionKeys()]);
  // Rotation must include every item and every Theia session. Treat an
  // unavailable inventory as a failed operation rather than sending a partial
  // rewrap list to the server.
  if (!items || !sessions) return false;
  if (sessions.some((session) => session.vk_version !== keys.vk_version)) return false;
  const newVk = generateVaultKey();
  let rewrapped: Array<{ item_id: string; item_key_wrapped: string; item_key_wrapped_before: string }>;
  let rewrappedSessions: Array<{ id: string; item_key_wrapped: string; item_key_wrapped_before: string }>;
  try {
    [rewrapped, rewrappedSessions] = await Promise.all([
      Promise.all(
        items.map(async (item) => ({
          item_id: item.id,
          item_key_wrapped: await rewrapItemKeyForVaultKey(currentVk, newVk, item.id, item.item_key_wrapped),
          item_key_wrapped_before: item.item_key_wrapped,
        })),
      ),
      Promise.all(
        sessions.map(async (session) => ({
          id: session.id,
          item_key_wrapped: await rewrapItemKeyForVaultKey(currentVk, newVk, session.id, session.item_key_wrapped),
          item_key_wrapped_before: session.item_key_wrapped,
        })),
      ),
    ]);
  } catch {
    // A wrapped key that cannot be opened under the current VK (for example a
    // legacy stale row) must abort rotation before the envelope is replaced.
    return false;
  }

  const salt = generateVaultSalt();
  const wrapped_vk = await rewrapVaultKeyForPassword(newVk, password, salt, keys.kdf_params);
  const recovery_blob = await rewrapVaultKeyForRecovery(
    newVk,
    recoveryPhrase,
    decodeB64(keys.recovery_salt),
    keys.kdf_params,
  );
  const ok = await revokeDeviceAndRotate({
    current_srp: proof,
    device_id: deviceId,
    current_device_id: currentDeviceId,
    vk_version: keys.vk_version,
    salt: encodeB64(salt),
    recovery_salt: keys.recovery_salt,
    kdf_params: keys.kdf_params,
    wrapped_vk,
    recovery_blob,
    item_keys: rewrapped,
    theia_session_keys: rewrappedSessions,
  });
  if (!ok) return false;

  const nextVersion = keys.vk_version + 1;
  setVaultKey(newVk, nextVersion, 'rotation');
  const device = await getOrCreateCurrentDevice();
  await saveVaultKeyForDevice(device, newVk, nextVersion);
  return true;
}
