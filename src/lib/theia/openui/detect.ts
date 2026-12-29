// Pure OpenUI segment detection for Theia assistant text. Splits fenced
// ```openui-lang``` blocks (or a bare whole-response program) out of prose.
export type OpenUiSegment = { kind: 'text'; text: string } | { kind: 'openui'; source: string; closed: boolean };

interface LineSlice {
  start: number;
  end: number;
  raw: string;
}

const OPENUI_FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*openui-lang(?:[ \t].*)?$/i;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function sliceLines(text: string): LineSlice[] {
  const lines: LineSlice[] = [];
  let start = 0;
  while (start < text.length) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 ? text.length : nl + 1;
    let rawEnd = nl === -1 ? text.length : nl;
    if (rawEnd > start && text[rawEnd - 1] === '\r') rawEnd -= 1;
    lines.push({ start, end, raw: text.slice(start, rawEnd) });
    start = end;
  }
  return lines;
}

function matchingClose(raw: string, marker: string): boolean {
  const match = FENCE_CLOSE.exec(raw);
  if (!match) return false;
  const found = match[1];
  return found[0] === marker[0] && found.length >= marker.length;
}

function isBareOpenUiProgram(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.includes('```') || trimmed.includes('~~~')) return false;
  const lines = trimmed.split(/\r?\n/);
  const firstNonEmpty = lines.find((line) => line.trim().length > 0);
  if (!firstNonEmpty || !/^root\s*=\s*[A-Z][A-Za-z0-9_]*\s*\(/.test(firstNonEmpty.trim())) return false;
  for (const line of lines) {
    const content = line.trim();
    if (!content) continue;
    if (/^root\s*=/.test(content)) continue;
    if (/^(?:\$?[A-Za-z_][\w$]*)\s*=/.test(content)) continue;
    if (/^[\s)\]}\,"']/.test(line)) continue;
    return false;
  }
  return true;
}

export function splitOpenUiSegments(text: string, options?: { streaming?: boolean }): OpenUiSegment[] {
  void options;
  if (!text) return [];
  const segments: OpenUiSegment[] = [];
  const lines = sliceLines(text);
  let textStart = 0;
  let sawFence = false;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const opener = OPENUI_FENCE_OPEN.exec(line.raw);
    if (!opener) {
      index += 1;
      continue;
    }
    sawFence = true;
    const before = text.slice(textStart, line.start);
    if (before) segments.push({ kind: 'text', text: before });
    const marker = opener[1];
    let close: LineSlice | null = null;
    let closeIndex = index + 1;
    while (closeIndex < lines.length) {
      if (matchingClose(lines[closeIndex].raw, marker)) {
        close = lines[closeIndex];
        break;
      }
      closeIndex += 1;
    }
    const contentEnd = close ? close.start : text.length;
    let source = text.slice(line.end, contentEnd);
    if (close) source = source.replace(/(?:\r\n|\n|\r)$/, '');
    segments.push({ kind: 'openui', source, closed: close !== null });
    if (!close) {
      textStart = text.length;
      break;
    }
    const consumed = close.end;
    textStart = consumed;
    index = closeIndex + 1;
  }
  const rest = text.slice(textStart);
  if (rest) segments.push({ kind: 'text', text: rest });
  if (!sawFence && isBareOpenUiProgram(text)) {
    return [{ kind: 'openui', source: text.trim(), closed: true }];
  }
  return segments;
}

export function hasOpenUiProgram(text: string, options?: { streaming?: boolean }): boolean {
  return splitOpenUiSegments(text, options).some((segment) => segment.kind === 'openui');
}
