// Wisp ticket resolution for Theia's guest network (docs/wisp.md §4 and §7).
//
// The guest's Wisp server URL embeds the ticket in its query string at kernel
// boot. unkernel's Wisp client reconnects with that same URL and has no
// ticket-refresh hook, so a transient ticket issuance failure (429 rate limit,
// 5xx, network error) or a ticket-less URL leaves the guest looking online
// (local DNS, fake IPs, optimistic TCP) while every TCP connect stalls.
// Resolve with bounded retries and surface a user notice when it fails.

import { theiaWispServerWithTicket } from './config.ts';

export interface TheiaWispTicketFailure {
  reason: 'http' | 'network' | 'invalid';
  status?: number;
  message: string;
}

export interface ResolveTheiaWispServersOptions {
  configured: string[];
  endpoint: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  notice?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
  /** Total attempts including the first, clamped to at least 1. Defaults to 3. */
  maxAttempts?: number;
  /** First exponential backoff delay in ms. Defaults to 250. */
  retryBaseMs?: number;
  /** Maximum exponential backoff delay in ms. Defaults to 2000. */
  retryMaxMs?: number;
  /** Maximum Retry-After delay in ms. Defaults to 2000. */
  retryAfterMaxMs?: number;
}

export interface TheiaWispServerResolution {
  /** Ticket attached when acquired; bare configured servers on failure. */
  servers: string[];
  ticket: string;
  attempts: number;
  failure: TheiaWispTicketFailure | null;
}

interface WispTicketResponse {
  ticket: string;
  wispUrl: string;
}

const NETWORK_FAILURE_MESSAGE = 'Wisp ticket unavailable; guest networking may be offline.';
const INVALID_FAILURE_MESSAGE = 'Wisp ticket unavailable (invalid response); guest networking may be offline.';

function httpFailureMessage(status: number): string {
  return `Wisp ticket unavailable (HTTP ${status}); guest networking may be offline.`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

async function readTicketResponse(response: Response): Promise<WispTicketResponse | null> {
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as { ticket?: unknown; wispUrl?: unknown };
  const ticket = typeof record.ticket === 'string' ? record.ticket.trim() : '';
  if (!ticket) return null;
  const wispUrl = typeof record.wispUrl === 'string' ? record.wispUrl.trim() : '';
  return { ticket, wispUrl };
}

function retryAfterDelayMs(response: Response, retryAfterMaxMs: number): number | null {
  const raw = response.headers.get('Retry-After');
  if (raw === null || !raw.trim()) return null;
  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds)) return null;
  return Math.min(Math.max(seconds * 1000, 0), retryAfterMaxMs);
}

function exponentialDelayMs(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(baseMs * 2 ** (attempt - 1), maxMs);
}

function successResult(configured: string[], payload: WispTicketResponse, attempts: number): TheiaWispServerResolution {
  const servers =
    payload.wispUrl && !configured.includes(payload.wispUrl) ? [payload.wispUrl, ...configured] : [...configured];
  return {
    servers: servers.map((server) => theiaWispServerWithTicket(server, payload.ticket)),
    ticket: payload.ticket,
    attempts,
    failure: null,
  };
}

export async function resolveTheiaWispServers(
  options: ResolveTheiaWispServersOptions,
): Promise<TheiaWispServerResolution> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleepImpl = options.sleep ?? defaultSleep;
  const requestedAttempts = options.maxAttempts ?? 3;
  const maxAttempts = Number.isFinite(requestedAttempts) ? Math.max(1, Math.trunc(requestedAttempts)) : 3;
  const retryBaseMs = Math.max(0, options.retryBaseMs ?? 250);
  const retryMaxMs = Math.max(0, options.retryMaxMs ?? 2000);
  const retryAfterMaxMs = Math.max(0, options.retryAfterMaxMs ?? 2000);

  let attempts = 0;
  let failure: TheiaWispTicketFailure = { reason: 'network', message: NETWORK_FAILURE_MESSAGE };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    let response: Response | null = null;
    try {
      response = await fetchImpl(options.endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
    } catch {
      failure = { reason: 'network', message: NETWORK_FAILURE_MESSAGE };
    }

    if (response) {
      if (response.ok) {
        const payload = await readTicketResponse(response);
        if (payload) return successResult(options.configured, payload, attempts);
        failure = { reason: 'invalid', message: INVALID_FAILURE_MESSAGE };
      } else {
        failure = { reason: 'http', status: response.status, message: httpFailureMessage(response.status) };
        if (!isRetryableStatus(response.status)) break;
      }
    }

    if (attempt < maxAttempts) {
      const retryAfter = response && failure.reason === 'http' ? retryAfterDelayMs(response, retryAfterMaxMs) : null;
      const delay = retryAfter ?? exponentialDelayMs(attempt, retryBaseMs, retryMaxMs);
      await sleepImpl(delay);
    }
  }

  options.log?.(failure.message);
  options.notice?.(failure.message);
  return {
    servers: [...options.configured],
    ticket: '',
    attempts,
    failure,
  };
}
