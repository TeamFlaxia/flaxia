// Theia model response stream helpers: abortable chunk reads, SSE/JSON
// sniffing for responses whose Content-Type is missing or not text/event-stream,
// and incremental SSE payload extraction. Pure browser/Node (fetch streams,
// AbortSignal, TextDecoder); never logs credentials or payloads.
import { TheiaModelError } from './model-ticket.ts';

export function isAborted(signal: AbortSignal | undefined, error?: unknown): boolean {
  if (signal?.aborted) return true;
  if (!error || typeof error !== 'object' || !('name' in error)) return false;
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

export function abortedError(cause?: unknown): TheiaModelError {
  return new TheiaModelError('aborted', 'Theia model request was aborted', cause === undefined ? undefined : { cause });
}

export async function readStreamChunk(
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

export interface TheiaOpenSseBody {
  kind: 'sse';
  reader: ReadableStreamDefaultReader<Uint8Array>;
  decoder: TextDecoder;
  initialText: string;
  signal?: AbortSignal;
}

export interface TheiaOpenJsonBody {
  kind: 'json';
  text: string;
}

export type TheiaOpenModelBody = TheiaOpenSseBody | TheiaOpenJsonBody;

const SSE_FIELD_PREFIXES = ['data:', 'event:', 'id:', ':'] as const;

/** Classify the first non-whitespace body text as SSE-like, JSON or still pending. */
export function classifyTheiaResponsePrefix(text: string): 'sse' | 'json' | 'pending' {
  const trimmed = text.replace(/^\ufeff/, '').replace(/^\s+/, '');
  if (!trimmed) return 'pending';
  for (const prefix of SSE_FIELD_PREFIXES) {
    if (trimmed.startsWith(prefix)) return 'sse';
    if (prefix.startsWith(trimmed)) return 'pending';
  }
  return 'json';
}

function releaseReader(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  try {
    reader.releaseLock();
  } catch {
    // The reader was already released or cancelled.
  }
}

function readErrorMessage(error: unknown, signal: AbortSignal | undefined): TheiaModelError {
  if (error instanceof TheiaModelError) return error;
  if (isAborted(signal, error)) return abortedError(error);
  return new TheiaModelError('stream_error', 'Failed to read the model response', { cause: error });
}

/**
 * Open a model response body. SSE responses stream immediately; responses with
 * another/missing Content-Type sniff the first non-whitespace body text so SSE
 * payloads are still read incrementally and JSON bodies are buffered as before.
 */
export async function openTheiaModelBody(response: Response, signal?: AbortSignal): Promise<TheiaOpenModelBody> {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.toLowerCase().includes('text/event-stream')) {
    if (!response.body) throw new TheiaModelError('stream_error', 'The model stream has no body');
    return {
      kind: 'sse',
      reader: response.body.getReader(),
      decoder: new TextDecoder(),
      initialText: '',
      ...(signal ? { signal } : {}),
    };
  }
  if (!response.body) return { kind: 'json', text: '' };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let initialText = '';
  let kind: 'sse' | 'json' | 'pending' = 'pending';
  let closed = false;
  try {
    while (kind === 'pending') {
      const result = await readStreamChunk(reader, signal);
      if (signal?.aborted) throw abortedError();
      if (result.done) {
        initialText += decoder.decode();
        closed = true;
        break;
      }
      if (result.value) initialText += decoder.decode(result.value, { stream: true });
      kind = classifyTheiaResponsePrefix(initialText);
    }
  } catch (error) {
    closed = true;
    await reader.cancel().catch(() => {});
    releaseReader(reader);
    throw readErrorMessage(error, signal);
  }
  if (kind === 'sse') {
    return {
      kind: 'sse',
      reader,
      decoder,
      initialText,
      ...(signal ? { signal } : {}),
    };
  }
  try {
    let text = initialText;
    if (!closed) {
      for (;;) {
        const result = await readStreamChunk(reader, signal);
        if (signal?.aborted) throw abortedError();
        if (result.done) {
          text += decoder.decode();
          closed = true;
          break;
        }
        if (result.value) text += decoder.decode(result.value, { stream: true });
      }
    }
    return { kind: 'json', text };
  } catch (error) {
    throw readErrorMessage(error, signal);
  } finally {
    if (!closed) await reader.cancel().catch(() => {});
    releaseReader(reader);
  }
}

/** Yield SSE payload strings incrementally until the stream ends or the caller stops. */
export async function* readTheiaSsePayloads(opened: TheiaOpenSseBody): AsyncGenerator<string> {
  const { reader, decoder, signal } = opened;
  const dataLines: string[] = [];
  const payloadQueue: string[] = [];
  let buffer = opened.initialText;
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
    collectLines();
    for (const payload of payloadQueue.splice(0)) yield payload;
    for (;;) {
      const result = await readStreamChunk(reader, signal);
      if (signal?.aborted) throw abortedError();
      if (result.done) {
        closed = true;
        break;
      }
      if (!result.value) continue;
      buffer += decoder.decode(result.value, { stream: true });
      collectLines();
      for (const payload of payloadQueue.splice(0)) yield payload;
    }
    if (!closed) return;
    buffer += decoder.decode();
    if (buffer) {
      for (const line of buffer.split('\n')) handleLine(line);
      buffer = '';
    }
    if (dataLines.length) {
      payloadQueue.push(dataLines.join('\n'));
      dataLines.length = 0;
    }
    for (const payload of payloadQueue.splice(0)) yield payload;
  } finally {
    if (!closed) await reader.cancel().catch(() => {});
    releaseReader(reader);
  }
}
