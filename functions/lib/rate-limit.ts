import type { Kv } from './ports/index.ts';
/**
 * KV-based rate limiter for media endpoints.
 *
 * Uses Cloudflare KV to track request counts per IP.
 * Falls through (allows request) if KV is unavailable.
 */

export interface RateLimitConfig {
  /** Maximum requests allowed within the window */
  maxRequests: number;
  /** Time window in seconds */
  windowSeconds: number;
  /** Whether a KV outage should be rejected instead of silently bypassed. */
  failureMode?: 'open' | 'closed';
}

export class RateLimitUnavailableError extends Error {
  constructor() {
    super('Rate-limit storage unavailable');
    this.name = 'RateLimitUnavailableError';
  }
}

const DEFAULT_CONFIG: RateLimitConfig = {
  maxRequests: 100,
  windowSeconds: 60,
};

/**
 * Storage increment support. Cloudflare KV exposes `sum()` (an atomic
 * server-side `value += n`); other platforms (and the in-memory test KV) do
 * not. When it exists we use it so concurrent requests cannot race a
 * read-modify-write into a burst past the configured ceiling.
 */
interface SummableKv {
  sum?(key: string, value: number): Promise<number>;
}

/**
 * Check rate limit for a given key (typically IP address).
 * Returns true if the request is allowed, false if rate-limited.
 */
export async function checkRateLimit(
  kv: Kv | undefined,
  key: string,
  config: RateLimitConfig = DEFAULT_CONFIG,
): Promise<boolean> {
  if (!kv) {
    if (config.failureMode === 'closed') throw new RateLimitUnavailableError();
    return true;
  }

  const now = Math.floor(Date.now() / 1000);
  const windowKey = `rl:${key}:${Math.floor(now / config.windowSeconds)}`;

  try {
    const increment = (kv as SummableKv).sum;
    if (increment) {
      // Atomic: the stored value is exactly the number of hits this window.
      const count = await increment.call(kv, windowKey, 1);
      if (count > config.maxRequests) return false;
      // TTLs can only be set with put(), so refresh the expiry once per
      // request. Cloudflare ignores TTL updates on unchanged values; failures
      // here never fail the request because a missing TTL only shortens the
      // window (never extends it).
      await kv.put(windowKey, String(count), {
        expirationTtl: Math.max(60, config.windowSeconds * 2), // KV requires >= 60s TTL
      });
      return true;
    }

    const current = await kv.get(windowKey);
    const count = current ? Number.parseInt(current, 10) : 0;

    if (count >= config.maxRequests) {
      return false;
    }

    await kv.put(windowKey, String(count + 1), {
      expirationTtl: Math.max(60, config.windowSeconds * 2), // KV requires >= 60s TTL
    });

    return true;
  } catch (error) {
    if (config.failureMode === 'closed') {
      console.error('Rate-limit KV read/write failed', error);
      throw new RateLimitUnavailableError();
    }
    return true;
  }
}

/**
 * Get client IP from request headers.
 *
 * Only Cloudflare's verified `CF-Connecting-IP` is trustworthy: any client can
 * send `X-Forwarded-For` / `X-Real-IP`, and falling back to them lets a caller
 * reset its own rate-limit bucket (or rotate identities) by forging a header.
 * Requests arriving without the Cloudflare header (local dev, some test/CI
 * setups) share the `unknown` bucket instead of each being able to pick one.
 */
export function getClientIp(request: Request): string {
  return request.headers.get('CF-Connecting-IP') || 'unknown';
}
