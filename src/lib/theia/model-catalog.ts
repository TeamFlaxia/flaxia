// Flaxia Theia model catalog: fetch provider model lists through the
// wisp-worker LLM forwarder (`/llm/<provider>/<models path>`, docs/wisp.md
// §10) with a short-lived Flaxia session ticket and the user's
// Vault-decrypted key per request.
//
// Pure browser/Node module (fetch, AbortSignal). Never logs tickets, keys,
// request bodies or responses. Errors are safe to show in the UI: error
// bodies are bounded and have the api key redacted.
import { readHttpErrorDetail } from './model-errors.ts';
import {
  asRecord,
  createTheiaTicketProvider,
  normalizeTheiaLlmBase,
  THEIA_DEFAULT_LLM_BASE_URL,
  TheiaModelError,
  type TheiaTicketProvider,
  type TheiaWispTicket,
} from './model-ticket.ts';
import { buildTheiaLlmUrl, normalizeTheiaApiKey, validateTheiaCredential } from './models.ts';
import { resolveTheiaSessionId, THEIA_SESSION_HEADER } from './session.ts';
import type { TheiaProviderCredential, TheiaProviderId } from './types.ts';

export interface TheiaModelOption {
  /** Model id sent in chat completion requests. */
  id: string;
  provider: TheiaProviderId;
  /** Display name advertised by the provider, when it differs from the id. */
  label?: string;
  description?: string;
  contextLength?: number;
}

export interface TheiaModelCatalogRequest {
  credential: TheiaProviderCredential;
  sessionId?: string;
  signal?: AbortSignal;
  llmBaseUrl?: string;
  ticketProvider?: TheiaTicketProvider;
  fetchImpl?: typeof fetch;
}

export const THEIA_MODEL_CATALOG_MAX_BYTES = 2 * 1024 * 1024;
export const THEIA_MAX_CATALOG_MODELS = 500;
const MAX_MODEL_ID_CHARS = 200;
const MAX_MODEL_LABEL_CHARS = 200;
const MAX_MODEL_DESCRIPTION_CHARS = 300;

const MODEL_LIST_PATHS: Record<TheiaProviderId, string> = {
  'opencode-go': 'openai/v1/models',
  commandcode: 'models',
  openrouter: 'models',
  byom: 'models',
};

function boundedString(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxChars ? trimmed.slice(0, maxChars) : trimmed;
}

function positiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const rounded = Math.floor(value);
  return rounded > 0 ? rounded : undefined;
}

/** Parse an OpenAI/OpenRouter/Anthropic-shaped model list into bounded options. */
export function parseTheiaModelCatalog(payload: unknown, provider: TheiaProviderId): TheiaModelOption[] {
  let list: unknown[] = [];
  if (Array.isArray(payload)) {
    list = payload;
  } else {
    const record = asRecord(payload);
    if (record) {
      if (Array.isArray(record.data)) list = record.data;
      else if (Array.isArray(record.models)) list = record.models;
    }
  }
  const seen = new Set<string>();
  const options: TheiaModelOption[] = [];
  for (const raw of list) {
    if (options.length >= THEIA_MAX_CATALOG_MODELS) break;
    const entry = asRecord(raw);
    if (!entry) continue;
    const id = boundedString(entry.id, MAX_MODEL_ID_CHARS);
    if (!id || seen.has(id)) continue;
    // The chat client only speaks OpenAI chat completions today. Providers
    // sometimes list embedding/decision models or endpoint-restricted models
    // that cannot be selected; omit those from the picker.
    if (typeof entry.type === 'string' && entry.type !== 'chat') continue;
    if (Array.isArray(entry.supported_endpoints)) {
      const endpoints = entry.supported_endpoints.filter((value): value is string => typeof value === 'string');
      if (
        endpoints.length > 0 &&
        !endpoints.some((value) => value === '/chat/completions' || value === 'chat/completions')
      ) {
        continue;
      }
    }
    seen.add(id);
    const option: TheiaModelOption = { id, provider };
    const label =
      boundedString(entry.name, MAX_MODEL_LABEL_CHARS) ?? boundedString(entry.display_name, MAX_MODEL_LABEL_CHARS);
    if (label && label !== id) option.label = label;
    const description = boundedString(entry.description, MAX_MODEL_DESCRIPTION_CHARS);
    if (description) option.description = description;
    const contextLength = positiveInteger(entry.context_length) ?? positiveInteger(entry.context_window);
    if (contextLength !== undefined) option.contextLength = contextLength;
    options.push(option);
  }
  return options;
}

function isAborted(signal: AbortSignal | undefined, error?: unknown): boolean {
  if (signal?.aborted) return true;
  if (!error || typeof error !== 'object' || !('name' in error)) return false;
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

function abortedError(cause?: unknown): TheiaModelError {
  return new TheiaModelError(
    'aborted',
    'Theia model list request was aborted',
    cause === undefined ? undefined : { cause },
  );
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } catch {
    return null;
  }
  return text;
}

/** Fetch the provider's model list through the Wisp LLM forwarder. */
export async function fetchTheiaModelCatalog(request: TheiaModelCatalogRequest): Promise<TheiaModelOption[]> {
  const credential = request.credential;
  const configErrors = validateTheiaCredential(credential);
  if (configErrors.length) throw new TheiaModelError('config', configErrors.join('; '));
  if (request.signal?.aborted) throw abortedError();

  const ticketProvider =
    request.ticketProvider ??
    createTheiaTicketProvider({ ...(request.fetchImpl ? { fetchImpl: request.fetchImpl } : {}) });
  let ticket: TheiaWispTicket;
  try {
    ticket = await ticketProvider.getTicket();
  } catch (error) {
    if (error instanceof TheiaModelError) throw error;
    throw new TheiaModelError('ticket_unavailable', 'Theia model ticket unavailable', { cause: error });
  }
  if (!ticket || typeof ticket.ticket !== 'string' || !ticket.ticket.trim()) {
    throw new TheiaModelError('ticket_unavailable', 'Theia model ticket unavailable');
  }

  const rawBase = request.llmBaseUrl?.trim() || ticket.llmBaseUrl || THEIA_DEFAULT_LLM_BASE_URL;
  let base: string;
  try {
    base = normalizeTheiaLlmBase(rawBase);
  } catch {
    throw new TheiaModelError('config', 'Invalid Wisp LLM base URL');
  }
  const url = buildTheiaLlmUrl(base, credential.provider, MODEL_LIST_PATHS[credential.provider]);

  const apiKey = normalizeTheiaApiKey(credential.apiKey);
  const headers = new Headers({
    Accept: 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'X-Flaxia-Ticket': ticket.ticket.trim(),
  });
  headers.set(THEIA_SESSION_HEADER, resolveTheiaSessionId(request.sessionId));
  if (credential.provider === 'byom') {
    const upstreamBase = credential.baseUrl?.trim();
    if (upstreamBase) headers.set('X-Flaxia-Upstream-Base', upstreamBase);
  }

  const fetchImpl = request.fetchImpl ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers, signal: request.signal });
  } catch (error) {
    if (isAborted(request.signal, error)) throw abortedError(error);
    throw new TheiaModelError('network_error', 'Failed to reach the model forwarder', { cause: error });
  }

  if (!response.ok) {
    const detail = await readHttpErrorDetail(response, apiKey);
    if (request.signal?.aborted) throw abortedError();
    throw new TheiaModelError('http_error', `Theia model list request failed (HTTP ${response.status}): ${detail}`, {
      status: response.status,
    });
  }

  const text = await readBoundedText(response, THEIA_MODEL_CATALOG_MAX_BYTES);
  if (request.signal?.aborted) throw abortedError();
  if (text === null) throw new TheiaModelError('catalog_error', 'Theia model list response could not be read');
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new TheiaModelError('catalog_error', 'Invalid JSON in the Theia model list');
  }
  return parseTheiaModelCatalog(payload, credential.provider);
}
