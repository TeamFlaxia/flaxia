// Theia model client shared types, errors, LLM base normalization and the
// short-lived Wisp ticket provider (https://wisp.flaxia.app/api/theia/wisp-ticket, docs/wisp.md §10).
// Never logs tickets, keys, request bodies or responses.
import { THEIA_WISP_TICKET_URL } from './config.ts';
import { normalizeTheiaBaseUrl } from './models.ts';

export const THEIA_TICKET_ENDPOINT = THEIA_WISP_TICKET_URL;
export const THEIA_TICKET_FALLBACK_ENDPOINT = '/api/theia/wisp-ticket';
export const THEIA_DEFAULT_LLM_BASE_URL = 'https://wisp.flaxia.app/llm';
const TICKET_REFRESH_MARGIN_MS = 30_000;

export type TheiaModelErrorCode =
  | 'config'
  | 'ticket_unavailable'
  | 'model_required'
  | 'http_error'
  | 'network_error'
  | 'stream_error'
  | 'catalog_error'
  | 'aborted';

export class TheiaModelError extends Error {
  readonly code: TheiaModelErrorCode;
  readonly status?: number;

  constructor(code: TheiaModelErrorCode, message: string, options?: { cause?: unknown; status?: number }) {
    super(message, options);
    this.name = 'TheiaModelError';
    this.code = code;
    if (options?.status !== undefined) this.status = options.status;
  }
}

export interface TheiaWispTicket {
  ticket: string;
  /** Unix timestamp in seconds. */
  expiresAt: number;
  ttlSeconds?: number;
  wispUrl?: string;
  /** Forwarder base from the ticket, e.g. https://wisp.flaxia.app/llm. */
  llmBaseUrl: string;
}

export interface TheiaTicketProvider {
  getTicket(): Promise<TheiaWispTicket>;
}

export interface TheiaTicketProviderOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  endpoint?: string;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * The ticket's llmBaseUrl is origin-style with `/llm` appended (default
 * `https://wisp.flaxia.app/llm`); buildTheiaLlmUrl adds `/llm/<provider>`.
 * Accept both the ticket form and an explicit origin URL.
 */
export function normalizeTheiaLlmBase(base: string): string {
  const normalized = normalizeTheiaBaseUrl(base);
  return normalized.replace(/\/llm$/i, '');
}

export function createTheiaTicketProvider(options: TheiaTicketProviderOptions = {}): TheiaTicketProvider {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const endpoint = options.endpoint ?? THEIA_TICKET_ENDPOINT;
  const endpoints = options.endpoint
    ? [options.endpoint]
    : endpoint === THEIA_TICKET_FALLBACK_ENDPOINT
      ? [endpoint]
      : [endpoint, THEIA_TICKET_FALLBACK_ENDPOINT];
  let cached: TheiaWispTicket | null = null;
  let inflight: Promise<TheiaWispTicket> | null = null;

  async function loadFrom(target: string): Promise<TheiaWispTicket> {
    let response: Response;
    try {
      response = await fetchImpl(target, {
        method: 'POST',
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
    } catch (error) {
      throw new TheiaModelError('ticket_unavailable', 'Could not reach the Theia ticket endpoint', { cause: error });
    }
    if (!response.ok) {
      throw new TheiaModelError('ticket_unavailable', `Theia ticket request failed (HTTP ${response.status})`, {
        status: response.status,
      });
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      throw new TheiaModelError('ticket_unavailable', 'Invalid Theia ticket response', { cause: error });
    }
    const record = asRecord(payload);
    const ticket = record && typeof record.ticket === 'string' ? record.ticket.trim() : '';
    const expiresAt =
      record && typeof record.expiresAt === 'number' && Number.isFinite(record.expiresAt) ? record.expiresAt : null;
    if (!ticket || expiresAt === null) {
      throw new TheiaModelError('ticket_unavailable', 'Invalid Theia ticket response');
    }
    let llmBaseUrl = THEIA_DEFAULT_LLM_BASE_URL;
    const rawBase = record?.llmBaseUrl;
    if (typeof rawBase === 'string' && rawBase.trim()) {
      try {
        normalizeTheiaLlmBase(rawBase);
        llmBaseUrl = rawBase.trim();
      } catch {
        // Invalid base in the response: fall back to the documented default.
      }
    }
    const parsed: TheiaWispTicket = { ticket, expiresAt, llmBaseUrl };
    if (record) {
      if (typeof record.ttlSeconds === 'number' && Number.isFinite(record.ttlSeconds)) {
        parsed.ttlSeconds = record.ttlSeconds;
      }
      if (typeof record.wispUrl === 'string' && record.wispUrl.trim()) parsed.wispUrl = record.wispUrl.trim();
    }
    cached = parsed;
    return parsed;
  }

  async function load(): Promise<TheiaWispTicket> {
    let lastError: unknown;
    for (const target of endpoints) {
      try {
        return await loadFrom(target);
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError instanceof TheiaModelError) throw lastError;
    throw new TheiaModelError('ticket_unavailable', 'Invalid Theia ticket response');
  }

  return {
    async getTicket(): Promise<TheiaWispTicket> {
      if (cached && now() < cached.expiresAt * 1000 - TICKET_REFRESH_MARGIN_MS) return cached;
      if (!inflight) {
        inflight = load().finally(() => {
          inflight = null;
        });
      }
      return inflight;
    },
  };
}
