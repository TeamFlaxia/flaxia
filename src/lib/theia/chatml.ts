/**
 * ChatML parsing for Theia chat messages.
 *
 * Models sometimes stream raw ChatML turns:
 *   <|im_start|>assistant\n...<|im_end|>
 *
 * The parser is pure and streaming-safe: an incomplete trailing turn is kept
 * with `complete: false`, and special tokens are never exposed in segment text.
 */
export interface TheiaChatMlSegment {
  key: string;
  /** Lowercased, trimmed role; empty roles default to `assistant`. */
  role: string;
  text: string;
  complete: boolean;
}

export interface TheiaChatMlParse {
  isChatMl: boolean;
  segments: TheiaChatMlSegment[];
}

const START = '<|im_start|>';
const END = '<|im_end|>';
const SEP = '<|im_sep|>';
const ENDOFTEXT = '<|endoftext|>';
const ALL_TOKENS = [START, END, SEP, ENDOFTEXT] as const;
const CONTENT_TERMINATORS = [END, START, ENDOFTEXT] as const;

function normalizeRole(raw: string): string {
  const role = raw.trim().toLowerCase();
  return role || 'assistant';
}

function firstTokenIndex(source: string, from: number, tokens: readonly string[]): number {
  let best = -1;
  for (const token of tokens) {
    const index = source.indexOf(token, from);
    if (index !== -1 && (best === -1 || index < best)) best = index;
  }
  return best;
}

function normalizeContent(raw: string): string {
  return raw.replaceAll(SEP, '\n').replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

function sanitizePreamble(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replaceAll(SEP, '\n').replaceAll(END, '').replaceAll(ENDOFTEXT, '').trim();
}

export function parseChatMl(input: string): TheiaChatMlParse {
  if (!input.includes(START)) {
    return { isChatMl: false, segments: [] };
  }

  const source = input.replace(/\r\n/g, '\n');
  const segments: TheiaChatMlSegment[] = [];

  function pushSegment(role: string, text: string, complete: boolean): void {
    if (!text.trim()) return;
    segments.push({
      key: `chatml:${segments.length}`,
      role,
      text,
      complete,
    });
  }

  let cursor = source.indexOf(START);

  const preamble = sanitizePreamble(source.slice(0, cursor));
  if (preamble) pushSegment('assistant', preamble, true);

  while (cursor !== -1) {
    const afterStart = cursor + START.length;

    const nextSpecial = firstTokenIndex(source, afterStart, ALL_TOKENS);
    const newline = source.indexOf('\n', afterStart);
    let roleEnd: number;
    if (newline === -1) roleEnd = nextSpecial === -1 ? source.length : nextSpecial;
    else if (nextSpecial === -1) roleEnd = newline;
    else roleEnd = Math.min(newline, nextSpecial);

    const role = normalizeRole(source.slice(afterStart, roleEnd));
    let contentStart: number;
    if (newline !== -1 && roleEnd === newline) contentStart = newline + 1;
    else contentStart = roleEnd;

    const endIndex = firstTokenIndex(source, contentStart, CONTENT_TERMINATORS);
    const stop = endIndex === -1 ? source.length : endIndex;
    const text = normalizeContent(source.slice(contentStart, stop));

    if (endIndex === -1) {
      pushSegment(role, text, false);
      break;
    }

    const terminator = CONTENT_TERMINATORS.find((token) => source.startsWith(token, endIndex));
    if (terminator === END) {
      pushSegment(role, text, true);
      cursor = source.indexOf(START, endIndex + END.length);
    } else if (terminator === START) {
      pushSegment(role, text, false);
      cursor = endIndex;
    } else {
      // <|endoftext|> ends the chat stream; it never marks a block complete.
      pushSegment(role, text, false);
      break;
    }
  }

  return { isChatMl: true, segments };
}

export function chatMlPlainText(input: string): string {
  const parsed = parseChatMl(input);
  if (!parsed.isChatMl) return input;
  return parsed.segments
    .filter((segment) => segment.text.length > 0)
    .map((segment) => segment.text)
    .join('\n\n');
}
