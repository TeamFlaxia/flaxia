// Flaxia Computers: portable per-account aarch64 Linux PC.
//
// The account owns exactly one PC. The image is canonical and read-only; all
// changes live in the account-scoped unkernel data disk. Keep the name stable:
// renaming either part starts a fresh PC (the user's old disk stays untouched).

export const COMPUTERS_IMAGE_PATH = '/computers/flaxia-computers.erofs';
export const COMPUTERS_DISK_PREFIX = 'flaxia-computers';
export const COMPUTERS_DISK_VERSION = 'v1';
export const COMPUTERS_DISPLAY_WIDTH = 1280;
export const COMPUTERS_DISPLAY_HEIGHT = 800;

/**
 * A 64-bit FNV-1a digest as 16 lowercase hex characters. It keeps distinct
 * account ids on distinct disks even when they sanitize to the same prefix.
 */
function accountDigest(accountId: string): string {
  const FNV_OFFSET = 0xcbf29ce484222325n;
  const FNV_PRIME = 0x100000001b3n;
  const MASK = 0xffffffffffffffffn;
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(accountId)) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * IndexedDB/OPFS-safe key for a Flaxia account id: a readable prefix plus a
 * digest of the id, so two different accounts can never share one data disk.
 */
export function computersAccountKey(accountId: string): string {
  const trimmed = accountId.trim();
  if (!trimmed) throw new Error('Flaxia account id is required for Computers');
  const prefix = trimmed
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return `${prefix || 'account'}-${accountDigest(trimmed)}`;
}

/** unkernel's data-disk store name for this account. */
export function computersDiskName(accountId: string): string {
  return `${COMPUTERS_DISK_PREFIX}-${computersAccountKey(accountId)}`;
}

/** The same-origin image URL. `VITE_COMPUTERS_IMAGE_URL` can point at a mirror. */
export function computersImageUrl(override?: string): string {
  const value = override?.trim();
  return value || COMPUTERS_IMAGE_PATH;
}
