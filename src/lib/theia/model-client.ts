// Flaxia Theia model client: calls provider models through the wisp-worker
// LLM forwarder (`/llm/<provider>/...`, docs/wisp.md §10) with a short-lived
// Flaxia session ticket and the user's Vault-decrypted key per request.
//
// Pure browser/Node module (fetch, streams, AbortSignal). Never logs tickets,
// keys, request bodies or responses. Errors are safe to show in the UI: error
// bodies are bounded and have the api key redacted.

import { errorMessageFromPayload, readHttpErrorDetail } from './model-errors.ts';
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
import { createTheiaThinkFilter } from './think-filter.ts';
import type {
  TheiaJsonSchema,
  TheiaProviderCredential,
  TheiaProviderId,
  TheiaToolCall,
  TheiaToolDefinition,
  TheiaUsage,
} from './types.ts';

export {
  createTheiaTicketProvider,
  normalizeTheiaLlmBase,
  THEIA_DEFAULT_LLM_BASE_URL,
  THEIA_TICKET_ENDPOINT,
  TheiaModelError,
  type TheiaModelErrorCode,
  type TheiaTicketProvider,
  type TheiaTicketProviderOptions,
  type TheiaWispTicket,
} from './model-ticket.ts';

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
  | { type: 'thinking-delta'; text: string }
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

interface ToolCallAccumulator {
  index: number;
  id: string;
  name: string;
  arguments: string;
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function nestedCachedTokens(value: unknown): number | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  return finiteNonNegative(record.cached_tokens);
}

function extractUsage(value: unknown): TheiaUsage | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const usage: TheiaUsage = {};
  const inputTokens = finiteNonNegative(record.prompt_tokens) ?? finiteNonNegative(record.input_tokens);
  if (inputTokens !== undefined) usage.inputTokens = inputTokens;
  const outputTokens = finiteNonNegative(record.completion_tokens) ?? finiteNonNegative(record.output_tokens);
  if (outputTokens !== undefined) usage.outputTokens = outputTokens;
  const totalTokens = finiteNonNegative(record.total_tokens);
  if (totalTokens !== undefined) usage.totalTokens = totalTokens;
  const cachedInputTokens =
    nestedCachedTokens(record.prompt_tokens_details) ??
    nestedCachedTokens(record.input_tokens_details) ??
    finiteNonNegative(record.cached_tokens) ??
    finiteNonNegative(record.cache_read_input_tokens) ??
    finiteNonNegative(record.prompt_cache_hit_tokens);
  if (cachedInputTokens !== undefined) usage.cachedInputTokens = cachedInputTokens;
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

export async function* streamTheiaChatCompletion(request: TheiaModelRequest): AsyncGenerator<TheiaModelStreamEvent> {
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

  const apiKey = normalizeTheiaApiKey(credential.apiKey);
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    Authorization: `Bearer ${apiKey}`,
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

  if (!response.ok) {
    const detail = await readHttpErrorDetail(response, apiKey);
    if (request.signal?.aborted) throw abortedError();
    throw new TheiaModelError('http_error', `Theia model request failed (HTTP ${response.status}): ${detail}`, {
      status: response.status,
    });
  }

  const content = { text: '' };
  const pendingThinking: TheiaModelStreamEvent[] = [];
  const thinkFilter = createTheiaThinkFilter({
    onThinking: (text) => {
      if (text) pendingThinking.push({ type: 'thinking-delta', text });
    },
  });
  const drainThinking = (): TheiaModelStreamEvent[] => pendingThinking.splice(0);
  const toolCalls = new Map<number, ToolCallAccumulator>();
  const state: { usage?: TheiaUsage; finishReason?: string } = {};

  function applyChatChunk(payload: unknown): TheiaModelStreamEvent[] {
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
    const events: TheiaModelStreamEvent[] = [];
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      events.push({ type: 'thinking-delta', text: delta.reasoning_content });
    }
    if (typeof delta.content === 'string' && delta.content) {
      const visible = thinkFilter.push(delta.content);
      events.push(...drainThinking());
      if (visible) {
        content.text += visible;
        events.push({ type: 'text-delta', text: visible });
      }
    }
    mergeToolCallDeltas(toolCalls, delta.tool_calls);
    return events;
  }

  function parseSsePayload(payload: string): TheiaModelStreamEvent[] | 'done' {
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
    const events = applyChatChunk(payload);
    for (const event of events) yield event;
    const tail = thinkFilter.flush();
    for (const event of drainThinking()) yield event;
    if (tail) {
      content.text += tail;
      yield { type: 'text-delta', text: tail };
    }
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
        for (const event of parsed) yield event;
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
        for (const event of parsed) yield event;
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
  const tail = thinkFilter.flush();
  for (const event of drainThinking()) yield event;
  if (tail) {
    content.text += tail;
    yield { type: 'text-delta', text: tail };
  }
  yield doneEvent(content.text, finalizeToolCalls(toolCalls.values()), state.usage, state.finishReason);
}
