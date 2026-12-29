// Streaming filter that removes inline reasoning blocks (`<think>…</think>`)
// from model output before it reaches deltas, history or the transcript.
// Handles tags split across chunks and drops an unclosed think block at flush.

export interface TheiaThinkFilter {
  /** Filter one streamed chunk; returns the visible text that is safe to emit. */
  push(chunk: string): string;
  /** Emit any trailing visible text; unclosed think blocks are dropped. */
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

export function createTheiaThinkFilter(): TheiaThinkFilter {
  let buffer = '';
  let inThink = false;

  const push = (chunk: string): string => {
    if (!chunk) return '';
    buffer += chunk;
    let output = '';
    for (;;) {
      if (inThink) {
        const close = CLOSE_TAG.exec(buffer);
        if (close) {
          buffer = buffer.slice(close.index + close[0].length);
          inThink = false;
          continue;
        }
        buffer = trailingClosePrefix(buffer);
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
    const output = inThink ? '' : buffer;
    buffer = '';
    inThink = false;
    return output;
  };

  return { push, flush };
}
