// Streaming filter that separates inline reasoning blocks (`<think>…</think>`)
// from model output. Visible text reaches deltas/history/transcript; reasoning
// is delivered through the optional `onThinking` callback (live UI only).
// Handles tags split across chunks and emits unclosed think content at flush.

export interface TheiaThinkFilterOptions {
  /** Receives reasoning text chunks (without `<think>` tags). */
  onThinking?: (text: string) => void;
}

export interface TheiaThinkFilter {
  /** Filter one streamed chunk; returns the visible text that is safe to emit. */
  push(chunk: string): string;
  /** Emit any trailing visible text; unclosed think blocks are dropped from output. */
  flush(): string;
}

const OPEN_TAG = /<\s*think(?:\s[^>]*)?>/i;
const CLOSE_TAG = /<\/\s*think\s*>/i;

function trailingPrefix(text: string, max = 64): string {
  const limit = Math.min(text.length, max);
  for (let len = limit; len > 0; len -= 1) {
    const suffix = text.slice(-len);
    const lower = suffix.toLowerCase();
    if ('<think'.startsWith(lower)) return suffix;
    if (/^<\s*think(?:\s[^>]*)?$/i.test(suffix)) return suffix;
  }
  return '';
}

function trailingClosePrefix(text: string, max = 64): string {
  const limit = Math.min(text.length, max);
  for (let len = limit; len > 0; len -= 1) {
    const suffix = text.slice(-len);
    const lower = suffix.toLowerCase();
    if ('</think'.startsWith(lower)) return suffix;
    if (/^<\/\s*think\s*$/i.test(suffix) || /^<\s*\/\s*think\s*$/i.test(suffix)) return suffix;
  }
  return '';
}

export function createTheiaThinkFilter(options: TheiaThinkFilterOptions = {}): TheiaThinkFilter {
  const onThinking = options.onThinking;
  let buffer = '';
  let inThink = false;

  const emitThinking = (text: string): void => {
    if (text && onThinking) onThinking(text);
  };

  const push = (chunk: string): string => {
    if (!chunk) return '';
    buffer += chunk;
    let output = '';
    for (;;) {
      if (inThink) {
        const close = CLOSE_TAG.exec(buffer);
        if (close) {
          emitThinking(buffer.slice(0, close.index));
          buffer = buffer.slice(close.index + close[0].length);
          inThink = false;
          continue;
        }
        const keep = trailingClosePrefix(buffer);
        const emit = buffer.slice(0, buffer.length - keep.length);
        emitThinking(emit);
        buffer = keep;
        return output;
      }
      const open = OPEN_TAG.exec(buffer);
      if (open) {
        output += buffer.slice(0, open.index);
        buffer = buffer.slice(open.index + open[0].length);
        inThink = true;
        continue;
      }
      const keep = trailingPrefix(buffer);
      if (keep) {
        output += buffer.slice(0, buffer.length - keep.length);
        buffer = keep;
      } else {
        output += buffer;
        buffer = '';
      }
      return output;
    }
  };

  const flush = (): string => {
    if (inThink) emitThinking(buffer);
    const output = inThink ? '' : buffer;
    buffer = '';
    inThink = false;
    return output;
  };

  return { push, flush };
}
