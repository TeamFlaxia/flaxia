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

/** IndexedDB/OPFS-safe suffix for a Flaxia account id. */
export function computersAccountKey(accountId: string): string {
  const key = accountId
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!key) throw new Error('Flaxia account id is required for Computers');
  return key.slice(0, 48);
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
