/**
 * Short-lived Wisp ticket signing/verification shared by the Flaxia Pages API
 * (issuer) and the Wisp Worker (`flaxia-wisp`, verifier). See docs/wisp.md §4.
 *
 * Format: `v1.<payload-b64url>.<sig-b64url>` where the signature is
 * HMAC-SHA256(secret, `v1.<payload-b64url>`) and the payload is JSON
 * `{ sub: userId, aud: 'theia', iat, exp }` (Unix seconds). Workers and Node 22
 * both provide WebCrypto, btoa/atob and TextEncoder/TextDecoder, so this module
 * stays dependency-free and never uses Node buffer globals.
 */

export const WISP_TICKET_AUDIENCE = 'theia';
export const WISP_TICKET_VERSION = 'v1';
// Theia embeds the ticket in the guest's Wisp server URL for the lifetime of
// the kernel; unkernel's Wisp client reconnects with that same URL and has no
// ticket-refresh hook. A 5 minute TTL made reconnects after 5 minutes fail
// with 401 while the guest still looked online (local DNS, fake IPs,
// optimistic TCP), so the default covers a whole 12 hour workspace session.
// Tickets stay user-bound and origin-gated; never log them.
export const WISP_TICKET_DEFAULT_TTL_SECONDS = 43200;

export interface WispTicketOptions {
  /** Lifetime in seconds. Defaults to 43200 (12 hours). */
  ttlSeconds?: number;
  /** Override the issuance clock (Unix seconds). Mainly for tests. */
  now?: number;
}

export interface WispTicket {
  ticket: string;
  /** Ticket expiry as Unix seconds (same value as the payload's `exp`). */
  expiresAt: number;
}

export interface VerifiedWispTicket {
  userId: string;
  /** Ticket expiry as Unix seconds. */
  expiresAt: number;
}

interface WispTicketPayload {
  sub: string;
  aud: string;
  iat: number;
  exp: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array | null {
  if (value.length === 0 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Mint a Wisp ticket bound to `userId`. The secret must be non-empty; callers
 * (the Pages route and the Worker) surface a configuration error when it is
 * missing instead of signing with an empty key.
 */
export async function createWispTicket(
  secret: string,
  userId: string,
  opts: WispTicketOptions = {},
): Promise<WispTicket> {
  if (!secret) throw new Error('wisp_ticket_secret_required');
  if (!userId) throw new Error('wisp_ticket_user_required');
  const ttl = opts.ttlSeconds ?? WISP_TICKET_DEFAULT_TTL_SECONDS;
  if (!Number.isFinite(ttl) || ttl <= 0) throw new Error('wisp_ticket_invalid_ttl');
  const issuedAt = opts.now ?? nowSeconds();
  const expiresAt = issuedAt + ttl;
  const payload: WispTicketPayload = {
    sub: userId,
    aud: WISP_TICKET_AUDIENCE,
    iat: issuedAt,
    exp: expiresAt,
  };
  const payloadPart = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${WISP_TICKET_VERSION}.${payloadPart}`;
  const key = await importHmacKey(secret, 'sign');
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
  return {
    ticket: `${signingInput}.${toBase64Url(new Uint8Array(signature))}`,
    expiresAt,
  };
}

/**
 * Verify a Wisp ticket. Returns null for malformed, expired, tampered, wrong
 * audience or wrong-secret tickets (an empty secret always rejects).
 */
export async function verifyWispTicket(
  secret: string,
  ticket: string,
  now: number = nowSeconds(),
): Promise<VerifiedWispTicket | null> {
  if (!secret || typeof ticket !== 'string') return null;
  const parts = ticket.split('.');
  if (parts.length !== 3) return null;
  const [version, payloadPart, signaturePart] = parts;
  if (version !== WISP_TICKET_VERSION) return null;
  const signature = fromBase64Url(signaturePart);
  if (!signature) return null;
  const signingInput = `${version}.${payloadPart}`;
  let valid = false;
  try {
    const key = await importHmacKey(secret, 'verify');
    const signatureBytes = new Uint8Array(signature.byteLength);
    signatureBytes.set(signature);
    // crypto.subtle.verify performs the HMAC comparison in constant time.
    valid = await crypto.subtle.verify('HMAC', key, signatureBytes, encoder.encode(signingInput));
  } catch {
    return null;
  }
  if (!valid) return null;

  const payloadBytes = fromBase64Url(payloadPart);
  if (!payloadBytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const payload = parsed as Partial<WispTicketPayload>;
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) return null;
  if (payload.aud !== WISP_TICKET_AUDIENCE) return null;
  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) return null;
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
  if (payload.exp <= payload.iat) return null;
  if (payload.exp <= now) return null;
  return { userId: payload.sub, expiresAt: payload.exp };
}
