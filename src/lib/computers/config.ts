// Flaxia Computers: a per-account Debian 13 PC in a Flaxia page.
//
// The desktop is unkernel's own Wayland desktop (wland): apps are Wayland
// windows in the page, with no Xfce and no X11. The image is unkernel's
// stock Debian image (read-only); changes live on the account's data disk.
// Keep the disk name stable: renaming either part starts a fresh PC (the old
// disk stays untouched).

export const COMPUTERS_IMAGE_PATH = '/computers/debian.erofs';
/** The desktop data disk (Firefox, OpenCode), imported on request (Settings). */
export const COMPUTERS_DESKTOP_DISK_PATH = '/computers/debian-desktop.kwsparse.gz';
export const COMPUTERS_DISK_PREFIX = 'flaxia-computers';
/** v2: the desktop data disk (Firefox, OpenCode); v1 disks are cleared at boot. */
export const COMPUTERS_DISK_VERSION = 'v2';
/** Replaced data disk versions, cleared when a PC boots (their owners keep nothing). */
export const COMPUTERS_RETIRED_DISK_VERSIONS = ['v1'] as const;
/**
 * The desktop data disk template's id. Bump it whenever the desktop disk is
 * rebuilt and uploaded: a disk seeded from an older template is replaced, so
 * a PC that once booted without the desktop apps heals instead of keeping an
 * empty disk. The owner accepts clearing old disks.
 */
export const COMPUTERS_DESKTOP_DISK_TEMPLATE = 'debian-desktop-1';
/**
 * A disk with at least this many non-zero blocks already holds the desktop
 * apps, so it is marked as desktop-seeded instead of replaced: the template
 * has 228,735 blocks and the bundled empty disk has ~554, and the count only
 * grows (a deleted file stays a zero-overwritten key).
 */
export const COMPUTERS_DESKTOP_DISK_ADOPT_BLOCKS = 100_000;
export const COMPUTERS_DISPLAY_WIDTH = 1280;
export const COMPUTERS_DISPLAY_HEIGHT = 800;
export const COMPUTERS_MEMORY_MIB = 2048;
export const COMPUTERS_CPUS = 4;

/**
 * The guest's Wayland relay (wlandr, `--link vsock:2:1023`) dials this host
 * port; the page listens on it and hands the connection to wland.
 */
export const COMPUTERS_WAYLAND_PORT = 1023;

/**
 * v1 uses unkernel.dev's public Wisp proxy. A Flaxia-owned proxy is a later,
 * separate deploy unit; override with VITE_COMPUTERS_WISP_SERVERS (comma
 * separated) to point at it.
 */
export const COMPUTERS_WISP_SERVERS = ['wss://wisp.unkernel.dev:6680/'];

/**
 * Plain-HTTP hosts answered by the page's fetch() instead of the Wisp proxy,
 * from a CORS mirror with the same paths under the base (unkernel's
 * DEFAULT_ROUTES): Debian's apt sources. This is what makes apt work: without
 * it the guest's HTTP to deb.debian.org goes through Wisp and stalls.
 */
export const COMPUTERS_NET_ROUTES: Readonly<Record<string, string>> = Object.freeze({
  'deb.debian.org': 'https://mirror.unkernel.dev/deb',
  'mirror.unkernel.dev': 'https://mirror.unkernel.dev',
});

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

/** The Wisp proxy list. `VITE_COMPUTERS_WISP_SERVERS` overrides the default. */
export function computersWispServers(override?: string): string[] {
  const servers = (override ?? '')
    .split(',')
    .map((server) => server.trim())
    .filter(Boolean);
  return servers.length ? servers : [...COMPUTERS_WISP_SERVERS];
}

/** The account data disk size in bytes (grows an existing disk; never shrinks). */
export const COMPUTERS_DISK_BYTES = 4 * 1024 * 1024 * 1024;
/** Minecraft Java Edition: the newest release that runs on guest GL 2.1. */
export const COMPUTERS_MINECRAFT_VERSION = '1.16.5';
export const COMPUTERS_MINECRAFT_MEMORY = '1G';
/** Where the guest-side launcher scripts live. */
export const COMPUTERS_APP_DIR = '$HOME/.flaxia-computers';
