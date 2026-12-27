// Flaxia Theia model client: calls provider models through the wisp-worker
// LLM forwarder (`/llm/<provider>/...`, docs/wisp.md §10) with a short-lived
// Flaxia session ticket and the user's Vault-decrypted key per request.
//
// Pure browser/Node module (fetch, streams, AbortSignal). Never logs tickets,
// keys, request bodies or responses. Errors are safe to show in the UI: error
// bodies are bounded and have the api key redacted.
import { buildTheiaLlmUrl, normalizeTheiaBaseUrl, validateTheiaCredential } from './models.ts';
import type {
  TheiaJsonSchema,
  TheiaProviderCredential,
  TheiaProviderId,
  TheiaToolCall,
  TheiaToolDefinition,
  TheiaUsage,
} from './types.ts';

export const THEIA_TICKET_ENDPOINT = '/api/theia/wisp-ticket';
export const THEIA_DEFAULT_LLM_BASE_URL = 'https://wisp.flaxia.app/llm';
const TICKET_REFRESH_MARGIN_MS = 30_000;
const MAX_ERROR_BODY_BYTES = 4096;
const MAX_ERROR_MESSAGE_CHARS = 500;

export type TheiaModelErrorCode =
  | 'config'
  | 'ticket_unavailable'
  | 'model_required'
  | 'http_error'
  | 'network_error'
  | 'stream_error'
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

export interface TheiaOpenAiToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface TheiaOpenAiTool {
  type: 'function';
  function: { name: string; description: string; parameters: TheiaJsonSchema };
}

/** OpenAI Chat Completions-compatible message shape. */
export interface TheiaChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: TheiaOpenAiToolCall[];
  tool_call_id?: string;
}

export type TheiaModelStreamEvent =
  | { type: 'text-delta'; text: string }
  | {
      type: 'done';
      content: string;
      toolCalls: TheiaToolCall[];
      usage?: TheiaUsage;
      finishReason?: string;
    };

export interface TheiaModelRequest {
  credential: TheiaProviderCredential;
  model?: string;
  messages: TheiaChatMessage[];
  tools?: readonly TheiaToolDefinition[];
  sessionId?: string;
  signal?: AbortSignal;
  llmBaseUrl?: string;
  ticketProvider?: TheiaTicketProvider;
  fetchImpl?: typeof fetch;
}

const CHAT_COMPLETION_PATHS: Record<TheiaProviderId, string> = {
  'opencode-go': 'openai/v1/chat/completions',
  commandcode: 'chat/completions',
  openrouter: 'chat/completions',
  byom: 'chat/completions',
};

function asRecord(value: unknown): Record<string, unknown> | null {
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

export function toOpenAiTools(definitions: readonly TheiaToolDefinition[]): TheiaOpenAiTool[] {
  return definitions.map((definition) => ({
    type: 'function',
    function: {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    },
  }));
}

function safeErrorText(raw: string, apiKey?: string): string {
  let text = raw;
  const key = apiKey?.trim();
  if (key) text = text.split(key).join('[redacted]');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > MAX_ERROR_MESSAGE_CHARS) text = `${text.slice(0, MAX_ERROR_MESSAGE_CHARS - 1)}…`;
  return text;
}

function errorMessageFromPayload(payload: unknown, apiKey?: string): string {
  if (typeof payload === 'string') return safeErrorText(payload, apiKey);
  const record = asRecord(payload);
  if (!record) return '';
  const error = record.error;
  if (typeof error === 'string') return safeErrorText(error, apiKey);
  const errorRecord = asRecord(error);
  if (errorRecord) {
    if (typeof errorRecord.message === 'string') return safeErrorText(errorRecord.message, apiKey);
    if (typeof errorRecord.code === 'string') return safeErrorText(errorRecord.code, apiKey);
  }
  if (typeof record.message === 'string') return safeErrorText(record.message, apiKey);
  return '';
}

async function readBoundedText(response: Response, maxBytes = MAX_ERROR_BODY_BYTES): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      text += decoder.decode(value, { stream: true });
      if (total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    text += decoder.decode();
  } catch {
    // A damaged error body still leaves the HTTP status useful.
  }
  return text.slice(0, maxBytes);
}

async function readHttpErrorDetail(response: Response, apiKey: string): Promise<string> {
  const raw = await readBoundedText(response);
  if (!raw.trim()) return `HTTP ${response.status}`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const message = parsed !== null ? errorMessageFromPayload(parsed, apiKey) : safeErrorText(raw, apiKey);
  return message || `HTTP ${response.status}`;
}

export function createTheiaTicketProvider(options: TheiaTicketProviderOptions = {}): TheiaTicketProvider {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const endpoint = options.endpoint ?? THEIA_TICKET_ENDPOINT;
  let cached: TheiaWispTicket | null = null;
  let inflight: Promise<TheiaWispTicket> | null = null;

  async function load(): Promise<TheiaWispTicket> {
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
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

interface ToolCallAccumulator {
  index: number;
  id: string;
  name: string;
  arguments: string;
}

function extractUsage(value: unknown): TheiaUsage | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const usage: TheiaUsage = {};
  if (typeof record.prompt_tokens === 'number' && Number.isFinite(record.prompt_tokens)) {
    usage.inputTokens = record.prompt_tokens;
  }
  if (typeof record.completion_tokens === 'number' && Number.isFinite(record.completion_tokens)) {
    usage.outputTokens = record.completion_tokens;
  }
  if (typeof record.total_tokens === 'number' && Number.isFinite(record.total_tokens)) {
    usage.totalTokens = record.total_tokens;
  }
  return Object.keys(usage).length ? usage : undefined;
}

function mergeToolCallDeltas(accumulators: Map<number, ToolCallAccumulator>, rawDeltas: unknown): void {
  if (!Array.isArray(rawDeltas)) return;
  let position = 0;
  for (const raw of rawDeltas) {
    const entry = asRecord(raw);
    const fallbackIndex = position;
    position += 1;
    if (!entry) continue;
    const rawIndex = entry.index;
    const index =
      typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : fallbackIndex;
    let acc = accumulators.get(index);
    if (!acc) {
      acc = { index, id: '', name: '', arguments: '' };
      accumulators.set(index, acc);
    }
    if (typeof entry.id === 'string' && entry.id && !acc.id) acc.id = entry.id;
    const fn = asRecord(entry.function);
    if (!fn) continue;
    if (typeof fn.name === 'string' && fn.name) {
      if (!acc.name) acc.name = fn.name;
      else if (!acc.name.endsWith(fn.name)) acc.name += fn.name;
    }
    if (typeof fn.arguments === 'string') acc.arguments += fn.arguments;
  }
}

let fallbackCallCounter = 0;

function fallbackCallId(index: number): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj?.randomUUID) return `call_${cryptoObj.randomUUID()}`;
  fallbackCallCounter += 1;
  return `call_${Date.now()}_${index}_${fallbackCallCounter}`;
}

function finalizeToolCalls(accumulators: Iterable<ToolCallAccumulator>): TheiaToolCall[] {
  const sorted = [...accumulators].sort((a, b) => a.index - b.index);
  return sorted.map((acc, position) => {
    const raw = acc.arguments.trim();
    let args: unknown = {};
    let argsError: string | undefined;
    if (raw) {
      try {
        args = JSON.parse(raw);
      } catch {
        args = {};
        argsError = 'Invalid tool arguments JSON';
      }
    }
    const call: TheiaToolCall = {
      callId: acc.id.trim() || fallbackCallId(position),
      tool: acc.name.trim(),
      args,
    };
    if (argsError) call.argsError = argsError;
    return call;
  });
}

function isAborted(signal: AbortSignal | undefined, error?: unknown): boolean {
  if (signal?.aborted) return true;
  if (!error || typeof error !== 'object' || !('name' in error)) return false;
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

function abortedError(cause?: unknown): TheiaModelError {
  return new TheiaModelError('aborted', 'Theia model request was aborted', cause === undefined ? undefined : { cause });
}

async function readStreamChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal?: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!signal) return reader.read();
  if (signal.aborted) {
    await reader.cancel().catch(() => {});
    throw abortedError();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      void reader.cancel().catch(() => {});
      reject(abortedError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        if (isAborted(signal, error)) reject(abortedError(error));
        else reject(new TheiaModelError('stream_error', 'Failed to read the model stream', { cause: error }));
      },
    );
  });
}

function doneEvent(
  content: string,
  toolCalls: TheiaToolCall[],
  usage?: TheiaUsage,
  finishReason?: string,
): TheiaModelStreamEvent {
  return {
    type: 'done',
    content,
    toolCalls,
    ...(usage ? { usage } : {}),
    ...(finishReason ? { finishReason } : {}),
  };
}

export async function* streamTheiaChatCompletion(
  request: TheiaModelRequest,
): AsyncGenerator<TheiaModelStreamEvent> {
  const credential = request.credential;
  const model = (request.model ?? credential.defaultModel ?? '').trim();
  if (!model) throw new TheiaModelError('model_required', 'A Theia model is required for this connection');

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
  const url = buildTheiaLlmUrl(base, credential.provider, CHAT_COMPLETION_PATHS[credential.provider]);

  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    Authorization: `Bearer ${credential.apiKey.trim()}`,
    'X-Flaxia-Ticket': ticket.ticket.trim(),
  });
  if (request.sessionId) headers.set('X-Flaxia-Session', request.sessionId);
  if (credential.provider === 'byom') {
    const upstreamBase = credential.baseUrl?.trim();
    if (upstreamBase) headers.set('X-Flaxia-Upstream-Base', upstreamBase);
  }

  const tools = request.tools ?? [];
  const body: Record<string, unknown> = {
    model,
    messages: request.messages,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (tools.length > 0) {
    body.tools = toOpenAiTools(tools);
    body.tool_choice = 'auto';
  }

  const fetchImpl = request.fetchImpl ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });
  } catch (error) {
    if (isAborted(request.signal, error)) throw abortedError(error);
    throw new TheiaModelError('network_error', 'Failed to reach the model forwarder', { cause: error });
  }

  const apiKey = credential.apiKey.trim();
  if (!response.ok) {
    const detail = await readHttpErrorDetail(response, apiKey);
    if (request.signal?.aborted) throw abortedError();
    throw new TheiaModelError('http_error', `Theia model request failed (HTTP ${response.status}): ${detail}`, {
      status: response.status,
    });
  }

  const content = { text: '' };
  const toolCalls = new Map<number, ToolCallAccumulator>();
  const state: { usage?: TheiaUsage; finishReason?: string } = {};

  function applyChatChunk(payload: unknown): string[] {
    const record = asRecord(payload);
    if (!record) return [];
    if (record.error !== undefined) {
      const message = errorMessageFromPayload(record, apiKey) || 'unknown error';
      throw new TheiaModelError('stream_error', `Model stream error: ${message}`);
    }
    const usage = extractUsage(record.usage);
    if (usage) state.usage = usage;
    const choices = Array.isArray(record.choices) ? record.choices : [];
    const choice = asRecord(choices[0]);
    if (!choice) return [];
    const finishReason = choice.finish_reason;
    if (typeof finishReason === 'string' && finishReason) state.finishReason = finishReason;
    const delta = asRecord(choice.delta) ?? asRecord(choice.message);
    if (!delta) return [];
    const deltas: string[] = [];
    if (typeof delta.content === 'string' && delta.content) {
      content.text += delta.content;
      deltas.push(delta.content);
    }
    mergeToolCallDeltas(toolCalls, delta.tool_calls);
    return deltas;
  }

  function parseSsePayload(payload: string): string[] | 'done' {
    if (!payload.trim()) return [];
    if (payload.trim() === '[DONE]') return 'done';
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new TheiaModelError('stream_error', 'Invalid JSON in the model stream');
    }
    return applyChatChunk(parsed);
  }

  const contentType = response.headers.get('content-type') ?? '';
  const isSse = contentType.toLowerCase().includes('text/event-stream');

  if (!isSse) {
    let rawText: string;
    try {
      rawText = await response.text();
    } catch (error) {
      if (isAborted(request.signal, error)) throw abortedError(error);
      throw new TheiaModelError('stream_error', 'Failed to read the model response', { cause: error });
    }
    if (request.signal?.aborted) throw abortedError();
    let payload: unknown;
    try {
      payload = JSON.parse(rawText);
    } catch {
      throw new TheiaModelError('stream_error', 'Invalid JSON from the model');
    }
    const deltas = applyChatChunk(payload);
    for (const delta of deltas) yield { type: 'text-delta', text: delta };
    yield doneEvent(content.text, finalizeToolCalls(toolCalls.values()), state.usage, state.finishReason);
    return;
  }

  if (!response.body) throw new TheiaModelError('stream_error', 'The model stream has no body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const signal = request.signal;
  const dataLines: string[] = [];
  const payloadQueue: string[] = [];
  let buffer = '';
  let doneReceived = false;
  let closed = false;

  function handleLine(rawLine: string): void {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      if (dataLines.length) {
        payloadQueue.push(dataLines.join('\n'));
        dataLines.length = 0;
      }
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    if (field !== 'data') return;
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    dataLines.push(value);
  }

  function collectLines(): void {
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      handleLine(line);
      newline = buffer.indexOf('\n');
    }
  }

  try {
    while (!doneReceived) {
      const result = await readStreamChunk(reader, signal);
      if (signal?.aborted) throw abortedError();
      if (result.done) {
        closed = true;
        break;
      }
      if (!result.value) continue;
      buffer += decoder.decode(result.value, { stream: true });
      collectLines();
      for (const payload of payloadQueue.splice(0)) {
        const parsed = parseSsePayload(payload);
        if (parsed === 'done') {
          doneReceived = true;
          break;
        }
        for (const delta of parsed) yield { type: 'text-delta', text: delta };
      }
      if (doneReceived) {
        await reader.cancel().catch(() => {});
        closed = true;
        break;
      }
    }

    if (!doneReceived) {
      buffer += decoder.decode();
      if (buffer) {
        for (const line of buffer.split('\n')) handleLine(line);
        buffer = '';
      }
      if (dataLines.length) {
        payloadQueue.push(dataLines.join('\n'));
        dataLines.length = 0;
      }
      for (const payload of payloadQueue.splice(0)) {
        const parsed = parseSsePayload(payload);
        if (parsed === 'done') {
          doneReceived = true;
          break;
        }
        for (const delta of parsed) yield { type: 'text-delta', text: delta };
      }
    }
  } finally {
    if (!closed) await reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      // The reader was already released or cancelled.
    }
  }

  if (signal?.aborted) throw abortedError();
  yield doneEvent(content.text, finalizeToolCalls(toolCalls.values()), state.usage, state.finishReason);
}
