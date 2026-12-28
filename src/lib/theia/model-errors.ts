// Safe model error body handling: bounded reads, JSON error extraction and
// api-key redaction. Never includes keys or provider request context.
const MAX_ERROR_BODY_BYTES = 4096;
const MAX_ERROR_MESSAGE_CHARS = 500;

export function safeErrorText(raw: string, apiKey?: string): string {
  let text = raw;
  const key = apiKey?.trim();
  if (key) text = text.split(key).join('[redacted]');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > MAX_ERROR_MESSAGE_CHARS) text = `${text.slice(0, MAX_ERROR_MESSAGE_CHARS - 1)}…`;
  return text;
}

export function errorMessageFromPayload(payload: unknown, apiKey?: string): string {
  if (typeof payload === 'string') return safeErrorText(payload, apiKey);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '';
  const record = payload as Record<string, unknown>;
  const error = record.error;
  if (typeof error === 'string') return safeErrorText(error, apiKey);
  if (error && typeof error === 'object' && !Array.isArray(error)) {
    const errorRecord = error as Record<string, unknown>;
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

export async function readHttpErrorDetail(response: Response, apiKey: string): Promise<string> {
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
