// Destination safety policy for the Wisp proxy and the BYOM LLM forwarder
// (docs/wisp.md §5 and §10). Lives apart from the WebSocket/session plumbing so
// it can be unit tested and reviewed on its own.

export type DestinationDecision = 'allow' | 'invalid' | 'blocked';

export interface DestinationPolicy {
  evaluate(hostname: string, port: number): DestinationDecision;
}

interface ParsedHost {
  kind: 'domain' | 'ipv4' | 'ipv6';
  host: string;
  octets?: [number, number, number, number];
  groups?: number[];
}

const BLOCKED_PRIVATE_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
  '.lan',
  '.intranet',
  '.corp',
  '.svc',
  '.arpa',
];

const BLOCKED_PRIVATE_NAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
  'kubernetes.default',
  'kubernetes.default.svc',
]);

const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function parseIpv4(raw: string): [number, number, number, number] | null {
  const parts = raw.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^[0-9]{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    octets.push(value);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

function parseIpv6(rawInput: string): number[] | null {
  let input = rawInput.toLowerCase();
  if (input.startsWith('[') && input.endsWith(']')) input = input.slice(1, -1);
  if (input.length === 0 || input.includes('%')) return null;
  if (!/^[0-9a-f:.]+$/.test(input)) return null;

  if (input.includes('.')) {
    const lastColon = input.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4 = parseIpv4(input.slice(lastColon + 1));
    if (!v4) return null;
    const high = ((v4[0] << 8) | v4[1]).toString(16);
    const low = ((v4[2] << 8) | v4[3]).toString(16);
    input = `${input.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = input.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const tokens = side.split(':');
    const groups: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      groups.push(Number.parseInt(token, 16));
    }
    return groups;
  };

  if (halves.length === 1) {
    const groups = parseSide(halves[0]);
    if (!groups || groups.length !== 8) return null;
    return groups;
  }
  const left = parseSide(halves[0]);
  const right = parseSide(halves[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseHost(raw: string): ParsedHost | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw !== raw.trim()) return null;
  if (raw.includes('\0')) return null;
  if (raw.length > 255) return null;
  if (/\s/.test(raw) || hasControlCharacter(raw)) return null;

  // Bare or bracketed IPv6 literal.
  if (raw.includes(':') || (raw.startsWith('[') && raw.endsWith(']'))) {
    const groups = parseIpv6(raw);
    if (!groups) return null;
    return { kind: 'ipv6', host: raw.toLowerCase(), groups };
  }

  let host = raw.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host.length === 0 || host.endsWith('.')) return null;
  if (host.length > 253) return null;

  // Numeric dotted strings must be a canonical IPv4 literal; ambiguous short
  // or leading-zero forms are rejected rather than passed to DNS.
  if (/^[0-9.]+$/.test(host)) {
    const octets = parseIpv4(host);
    if (!octets) return null;
    return { kind: 'ipv4', host, octets };
  }

  const labels = host.split('.');
  for (const label of labels) {
    if (!LABEL_PATTERN.test(label)) return null;
  }
  return { kind: 'domain', host };
}

function isBlockedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c, d] = octets;
  return (
    a === 0 || // 0.0.0.0/8 ("this network")
    a === 10 || // 10.0.0.0/8 private
    a === 127 || // 127.0.0.0/8 loopback
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local + cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 private
    (a === 168 && b === 63 && c === 129 && d === 16) || // Azure metadata
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // 192.0.2.0/24 TEST-NET-1
    (a === 192 && b === 88 && c === 99) || // 192.88.99.0/24 deprecated 6to4 relay
    (a === 192 && b === 168) || // 192.168.0.0/16 private
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking
    (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 TEST-NET-3
    a >= 224 // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved, 255.255.255.255 broadcast
  );
}

function ipv4FromGroups(high: number, low: number): [number, number, number, number] {
  return [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff];
}

function isBlockedIpv6(groups: number[]): boolean {
  const zeroPrefix = (count: number): boolean => groups.slice(0, count).every((g) => g === 0);

  if (zeroPrefix(8)) return true; // :: unspecified
  if (zeroPrefix(7) && groups[7] === 1) return true; // ::1 loopback

  // ::ffff:0:0/96 IPv4-mapped: judge by the embedded IPv4 address.
  if (zeroPrefix(5) && groups[5] === 0xffff) {
    return isBlockedIpv4(ipv4FromGroups(groups[6], groups[7]));
  }
  // ::/96 IPv4-compatible (deprecated, reserved): block outright.
  if (zeroPrefix(6)) return true;

  // 64:ff9b::/96 NAT64 well-known prefix: judge the embedded IPv4 address.
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
    return isBlockedIpv4(ipv4FromGroups(groups[6], groups[7]));
  }
  // 64:ff9b:1::/48 local-use NAT64.
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001) return true;
  // 100::/64 discard.
  if (groups[0] === 0x0100 && groups.slice(1, 4).every((g) => g === 0)) return true;
  // 2001::/32 Teredo and 2001:2::/48 benchmarking.
  if (groups[0] === 0x2001 && groups[1] === 0x0000) return true;
  if (groups[0] === 0x2001 && groups[1] === 0x0002 && groups[2] === 0) return true;
  // 2001:10::/28 ORCHID.
  if (groups[0] === 0x2001 && groups[1] >= 0x0010 && groups[1] <= 0x001f) return true;
  // 2001:db8::/32 documentation.
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;
  // 2002::/16 6to4: judge the embedded IPv4 address.
  if (groups[0] === 0x2002) {
    return isBlockedIpv4(ipv4FromGroups(groups[1], groups[2]));
  }
  // fc00::/7 unique local (includes fd00:ec2::254 metadata).
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local.
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  // fec0::/10 deprecated site-local.
  if ((groups[0] & 0xffc0) === 0xfec0) return true;
  // ff00::/8 multicast.
  if ((groups[0] & 0xff00) === 0xff00) return true;
  return false;
}

function isBlockedDomainName(host: string): boolean {
  if (BLOCKED_PRIVATE_NAMES.has(host)) return true;
  for (const suffix of BLOCKED_PRIVATE_SUFFIXES) {
    if (host.endsWith(suffix)) return true;
  }
  // Single-label names ("redis", "db") are internal names, never public
  // internet destinations.
  if (!host.includes('.')) return true;
  return false;
}

export function validateDestination(hostname: string, port: number): DestinationDecision {
  if (!Number.isInteger(port) || port < 1 || port > 0xffff) return 'invalid';
  if (port === 25) return 'blocked';
  const parsed = parseHost(hostname);
  if (!parsed) return 'invalid';
  switch (parsed.kind) {
    case 'ipv4':
      return isBlockedIpv4(parsed.octets!) ? 'blocked' : 'allow';
    case 'ipv6':
      return isBlockedIpv6(parsed.groups!) ? 'blocked' : 'allow';
    case 'domain':
      return isBlockedDomainName(parsed.host) ? 'blocked' : 'allow';
  }
}

export const destinationPolicy: DestinationPolicy = {
  evaluate: validateDestination,
};

export interface ByomBase {
  origin: string;
  /** Normalized base path: '/' for a root base, otherwise '/prefix' (no trailing slash). */
  basePath: string;
  /** origin + basePath without a trailing slash (empty path for root). */
  baseUrl: string;
}

export type ByomBaseResult = { ok: true; base: ByomBase } | { ok: false; status: 400 | 403; reason: string };

function decodePathSegmentsForValidation(rawPath: string): string[] | null {
  if (rawPath.length > 2048) return null;
  if (rawPath.includes('\\') || rawPath.includes('\0')) return null;
  const segments: string[] = [];
  for (const rawSegment of rawPath.split('/')) {
    if (rawSegment === '') continue;
    if (rawSegment === '.' || rawSegment === '..') return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }
    if (decoded === '.' || decoded === '..') return null;
    if (decoded.includes('/') || decoded.includes('\\') || /\s/.test(decoded) || hasControlCharacter(decoded)) {
      return null;
    }
    // Reject double-encoded separators/dots (%252e -> decoded "%2e%2e").
    if (/%(?:[0-9a-f]{2})/i.test(decoded)) return null;
    segments.push(decoded);
  }
  return segments;
}

/** Validate an upstream path (already URL-encoded, starting with '/'). */
export function validateUrlPath(path: string): string | null {
  if (typeof path !== 'string' || !path.startsWith('/')) return null;
  if (path.includes('//') || path.includes('\\') || path.includes('\0')) return null;
  if (decodePathSegmentsForValidation(path) === null) return null;
  return path;
}

function rawPathOf(input: string): string {
  const schemeEnd = input.indexOf('://');
  if (schemeEnd === -1) return input;
  const afterAuthority = input.slice(schemeEnd + 3);
  const firstSlash = afterAuthority.indexOf('/');
  if (firstSlash === -1) return '/';
  const pathAndRest = afterAuthority.slice(firstSlash);
  const cut = pathAndRest.search(/[?#]/);
  return cut === -1 ? pathAndRest : pathAndRest.slice(0, cut);
}

/**
 * Validate and normalize a BYOM (bring your own model) upstream base URL:
 * HTTPS only, no credentials, public destination per the Wisp policy, no query
 * or hash, no path traversal in the raw input. Path prefixes are preserved.
 */
export function validateByomBaseUrl(raw: string): ByomBaseResult {
  if (typeof raw !== 'string') return { ok: false, status: 400, reason: 'invalid_url' };
  const input = raw.trim();
  if (input.length === 0 || input.length > 2048) return { ok: false, status: 400, reason: 'invalid_url' };
  const rawPath = rawPathOf(input);
  if (rawPath.includes('..') || /%2e%2e/i.test(rawPath) || /%2e/i.test(rawPath)) {
    return { ok: false, status: 400, reason: 'path_traversal' };
  }
  if (decodePathSegmentsForValidation(rawPath) === null) {
    return { ok: false, status: 400, reason: 'path_traversal' };
  }
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return { ok: false, status: 400, reason: 'invalid_url' };
  }
  if (parsed.protocol !== 'https:') return { ok: false, status: 403, reason: 'https_required' };
  if (parsed.username || parsed.password) return { ok: false, status: 403, reason: 'credentials_forbidden' };
  if (parsed.search || parsed.hash) return { ok: false, status: 400, reason: 'query_forbidden' };

  const port = parsed.port ? Number(parsed.port) : 443;
  const decision = validateDestination(parsed.hostname, port);
  if (decision === 'invalid') return { ok: false, status: 400, reason: 'invalid_destination' };
  if (decision === 'blocked') return { ok: false, status: 403, reason: 'destination_blocked' };

  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  const basePath = trimmedPath.length === 0 ? '/' : trimmedPath;
  const baseUrl = `${parsed.origin}${basePath === '/' ? '' : basePath}`;
  return { ok: true, base: { origin: parsed.origin, basePath, baseUrl } };
}

/**
 * Build a target URL for a BYOM upstream, keeping the final URL on the base's
 * origin and under its base path. Rejects traversal in the forwarded path.
 */
export function resolveByomTarget(
  base: ByomBase,
  restPath: string,
  search: string,
): { ok: true; url: URL } | { ok: false; reason: string } {
  const safeRest = restPath === '' ? '/' : validateUrlPath(restPath);
  if (safeRest === null) return { ok: false, reason: 'invalid_path' };
  let parsed: URL;
  try {
    parsed = new URL(`${base.baseUrl}${safeRest}${search}`);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (parsed.origin !== base.origin || parsed.username || parsed.password) {
    return { ok: false, reason: 'origin_escape' };
  }
  if (base.basePath !== '/') {
    if (parsed.pathname !== base.basePath && !parsed.pathname.startsWith(`${base.basePath}/`)) {
      return { ok: false, reason: 'base_path_escape' };
    }
  }
  return { ok: true, url: parsed };
}
