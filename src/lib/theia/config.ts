// Flaxia Theia Workspace: a per-account Alpine Linux workspace in a page.
//
// The distro image is read-only and served from the same origin; changes live
// on the account's data disk. Keep the disk name stable: renaming either part
// starts a fresh workspace (the old disk stays untouched).

export const THEIA_IMAGE_PATH = '/theia/alpine.erofs';
export const THEIA_DISK_PREFIX = 'flaxia-theia';
/** v1: the first Theia data disk format. */
export const THEIA_DISK_VERSION = 'v1';
/** The account data disk size in bytes (grows an existing disk; never shrinks). */
export const THEIA_DISK_BYTES = 4 * 1024 * 1024 * 1024;
export const THEIA_DISPLAY_WIDTH = 1280;
export const THEIA_DISPLAY_HEIGHT = 800;
export const THEIA_MEMORY_MIB = 1024;
export const THEIA_CPUS = 4;
/** Firefox handles fewer worker CPUs better (the unkernel README suggests 2 there). */
export const THEIA_FIREFOX_CPUS = 2;

/** The Flaxia-owned Wisp proxy; override with VITE_THEIA_WISP_SERVERS (comma separated). */
export const THEIA_WISP_SERVERS = ['wss://wisp.flaxia.app/'];

/** The Wisp ticket endpoint on the Flaxia Wisp domain (derived from a Wisp server origin). */
export const THEIA_WISP_TICKET_URL = 'https://wisp.flaxia.app/api/theia/wisp-ticket';

/**
 * Plain-HTTP hosts answered by the page's fetch() instead of the Wisp proxy.
 * Alpine's HTTPS traffic goes through Wisp, so there are no static routes.
 */
export const THEIA_NET_ROUTES: Readonly<Record<string, string>> = Object.freeze({});

/** The guest CPU count: 2 in Firefox, 4 elsewhere, never more than the host has. */
export function theiaCpus(
  userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  cores = typeof navigator === 'undefined' ? 0 : (navigator.hardwareConcurrency ?? 0),
): number {
  const want = /\bFirefox\//.test(userAgent) ? THEIA_FIREFOX_CPUS : THEIA_CPUS;
  return cores > 0 ? Math.min(want, cores) : want;
}

/** The host device backends the boot asks for; the guest's GL and Vulkan stay lazy until first use. */
export interface TheiaDevices {
  /** Guest GL: Mesa's virgl on the page's WebGL2. */
  gl: boolean;
  /** The virtio-gpu device: /dev/dri, and with `gl` its 3D side (kept on: 2D without WebGL2). */
  gpu: boolean;
  /** Guest Vulkan: the page's WebGPU device. */
  vk: boolean;
}

function envValue(key: 'VITE_THEIA_IMAGE_URL' | 'VITE_THEIA_WISP_SERVERS' | 'VITE_THEIA_DEVICES'): string | undefined {
  const meta = import.meta as ImportMeta & { env?: Record<string, string | undefined> };
  return meta.env?.[key];
}

/**
 * What the page's browser can back. Guest Vulkan needs `navigator.gpu`
 * (WebGPU, which Firefox on Linux does not have); guest GL needs WebGL2.
 * Probing a context is the only way to know WebGL2 is usable, so the probe
 * releases it again: a page has only a handful.
 */
let hostDevices: { webgl2: boolean; webgpu: boolean } | null = null;
export function theiaHostDevices(): { webgl2: boolean; webgpu: boolean } {
  if (hostDevices) return hostDevices;
  let webgl2 = false;
  if (typeof document !== 'undefined') {
    try {
      const context = document.createElement('canvas').getContext('webgl2');
      webgl2 = !!context;
      context?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // A blocked canvas or a lost context: boot the rest without guest GL.
    }
  }
  const webgpu = typeof navigator !== 'undefined' && !!(navigator as Navigator & { gpu?: unknown }).gpu;
  hostDevices = { webgl2, webgpu };
  return hostDevices;
}

/**
 * The devices a user forces on, as a comma list (`?devices=vk,gl`, or
 * `all`), for a browser whose probe is wrong; a build can set
 * `VITE_THEIA_DEVICES` instead. Empty when nothing is forced.
 */
export function theiaDeviceOverride(search?: string): string {
  const params = new URLSearchParams(search ?? (typeof location === 'undefined' ? '' : location.search));
  return params.get('devices') ?? envValue('VITE_THEIA_DEVICES') ?? '';
}

/** The boot's device flags: what the browser can back, or what the user forced on. */
export function theiaDevices(host = theiaHostDevices(), override = theiaDeviceOverride()): TheiaDevices {
  const forced = new Set(
    override
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  const all = forced.has('all');
  return {
    gl: all || forced.has('gl') || host.webgl2,
    // virtio-gpu is the guest's /dev/dri and the display's scanout: it is a 2D
    // device without WebGL2, so it costs nothing to keep.
    gpu: true,
    vk: all || forced.has('vk') || host.webgpu,
  };
}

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
export function theiaAccountKey(accountId: string): string {
  const trimmed = accountId.trim();
  if (!trimmed) throw new Error('Flaxia account id is required for Theia');
  const prefix = trimmed
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return `${prefix || 'account'}-${accountDigest(trimmed)}`;
}

/** unkernel's data-disk store name for this account. */
export function theiaDiskName(accountId: string): string {
  return `${THEIA_DISK_PREFIX}-${theiaAccountKey(accountId)}`;
}

/** The same-origin image URL. `VITE_THEIA_IMAGE_URL` can point at a mirror. */
export function theiaImageUrl(override?: string): string {
  const value = (override ?? envValue('VITE_THEIA_IMAGE_URL') ?? '').trim();
  return value || THEIA_IMAGE_PATH;
}

/** The Wisp proxy list. `VITE_THEIA_WISP_SERVERS` overrides the default. */
export function theiaWispServers(override?: string): string[] {
  const raw = override ?? envValue('VITE_THEIA_WISP_SERVERS') ?? '';
  const servers = raw
    .split(',')
    .map((server) => server.trim())
    .filter(Boolean);
  return servers.length ? servers : [...THEIA_WISP_SERVERS];
}

/**
 * Map a Wisp WebSocket server URL to its HTTP ticket endpoint on the same
 * origin (docs/wisp.md §10). Falls back to the Flaxia Wisp ticket URL.
 */
export function theiaWispTicketEndpoint(server?: string): string {
  const raw = server?.trim() || THEIA_WISP_SERVERS[0] || THEIA_WISP_TICKET_URL;
  try {
    const url = new URL(raw);
    if (url.protocol === 'wss:') url.protocol = 'https:';
    else if (url.protocol === 'ws:') url.protocol = 'http:';
    else if (url.protocol !== 'https:' && url.protocol !== 'http:') return THEIA_WISP_TICKET_URL;
    url.pathname = '/api/theia/wisp-ticket';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return THEIA_WISP_TICKET_URL;
  }
}

/**
 * Attach the short-lived Wisp ticket to a server URL. The browser WebSocket
 * handshake cannot carry custom headers, so the Wisp v1 upgrade authenticates
 * with `?ticket=…` (docs/wisp.md §4).
 */
export function theiaWispServerWithTicket(server: string, ticket: string): string {
  const trimmed = ticket.trim();
  if (!trimmed) return server;
  try {
    const url = new URL(server);
    url.searchParams.set('ticket', trimmed);
    return url.toString();
  } catch {
    return server;
  }
}
