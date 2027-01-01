// Pure action helpers for Theia's upstream OpenUI renderer (docs/theia.md
// §Generative UI). Kept free of React/OpenUI imports so unit tests and the
// lazy browser island can share the same safe action policy.

export interface TheiaOpenUiActionEventLike {
  type?: unknown;
  params?: unknown;
  humanFriendlyMessage?: unknown;
  formState?: unknown;
  formName?: unknown;
}

const MAX_CLIPBOARD_CHARS = 10000;
const MAX_ASSISTANT_MESSAGE_CHARS = 4000;
const MAX_FORM_LINES = 24;
const MAX_FORM_LINE_CHARS = 240;
const MAX_FORM_DEPTH = 3;
const SENSITIVE_FIELD = /(?:api[-_]?key|token|secret|password|passwd|credential|authorization|cookie)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPrimitive(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function boundedLine(key: string, value: string): string {
  const line = `${key}: ${value}`;
  return line.length > MAX_FORM_LINE_CHARS ? `${line.slice(0, MAX_FORM_LINE_CHARS - 1)}…` : line;
}

function primitiveText(value: string | number | boolean): string {
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}

function collectFormLines(record: Record<string, unknown>, prefix: string, lines: string[], depth: number): void {
  if (depth > MAX_FORM_DEPTH) return;
  for (const [name, value] of Object.entries(record)) {
    if (lines.length >= MAX_FORM_LINES) return;
    if (!name || SENSITIVE_FIELD.test(name)) continue;
    const key = prefix ? `${prefix}.${name}` : name;
    if (isPrimitive(value)) {
      lines.push(boundedLine(key, primitiveText(value)));
      continue;
    }
    if (Array.isArray(value) && value.every(isPrimitive)) {
      lines.push(boundedLine(key, value.map(primitiveText).join(', ')));
      continue;
    }
    if (!isRecord(value)) continue;
    // Form field state is usually `{ value, componentType }`; unwrap it so the
    // message stays readable instead of embedding component metadata.
    if ('value' in value && isPrimitive(value.value)) {
      lines.push(boundedLine(key, primitiveText(value.value)));
      continue;
    }
    collectFormLines(value, key, lines, depth + 1);
  }
}

/**
 * Build the user-facing continuation message for an upstream `continue_conversation`
 * action (covers `@ToAssistant` and form submissions). Upstream sends the short
 * first-person `humanFriendlyMessage`; its rule says form values travel with the
 * message, so Theia appends a bounded, key-filtered summary of the form state.
 */
export function buildContinueConversationMessage(event: TheiaOpenUiActionEventLike): string {
  const rawMessage = typeof event.humanFriendlyMessage === 'string' ? event.humanFriendlyMessage.trim() : '';
  const lines: string[] = [];
  if (isRecord(event.formState)) collectFormLines(event.formState, '', lines, 0);
  const base = rawMessage || (lines.length > 0 ? 'Continue with the values above.' : '');
  if (!base) return '';
  if (lines.length === 0) return base.slice(0, MAX_ASSISTANT_MESSAGE_CHARS);
  const message = `${base}\n\nContext and form values:\n${lines.join('\n')}`;
  return message.slice(0, MAX_ASSISTANT_MESSAGE_CHARS);
}

/** Only absolute http:// and https:// URLs are safe to open from an action. */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
}

/** Bounded plain text for the custom `CopyToClipboard` action; null when unusable. */
export function safeClipboardText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!value || value.length > MAX_CLIPBOARD_CHARS) return null;
  return value;
}
