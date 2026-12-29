// Pure, safe Markdown AST parser for Theia assistant messages. `markdown-it`
// parses raw HTML into tokens that are never rendered as HTML strings: block
// HTML becomes an `html` AST block for the sandboxed TheiaHtmlPreview iframe
// and inline HTML stays escaped text. The AST is rendered by TheiaMarkdown.svelte
// through Svelte interpolation only (no HTML injection). Links are restricted
// to http:, https: and mailto:.
import MarkdownIt from 'markdown-it';

export type TheiaMarkdownInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'break' }
  | { type: 'strong'; children: TheiaMarkdownInline[] }
  | { type: 'em'; children: TheiaMarkdownInline[] }
  | { type: 'strike'; children: TheiaMarkdownInline[] }
  | { type: 'link'; href: string; children: TheiaMarkdownInline[] };

export interface TheiaMarkdownListItem {
  children: TheiaMarkdownBlock[];
}

export type TheiaMarkdownBlock =
  | { type: 'paragraph'; children: TheiaMarkdownInline[] }
  | { type: 'heading'; level: number; children: TheiaMarkdownInline[] }
  | { type: 'code_block'; language: string; text: string }
  | { type: 'blockquote'; children: TheiaMarkdownBlock[] }
  | { type: 'list'; ordered: boolean; start: number; items: TheiaMarkdownListItem[] }
  | { type: 'hr' }
  | { type: 'html'; text: string }
  | { type: 'table'; header: TheiaMarkdownInline[][]; rows: TheiaMarkdownInline[][][] };

const md = new MarkdownIt({
  html: true,
  breaks: true,
  linkify: false,
  typographer: false,
});

// Every link destination goes through safeTheiaHref below, so let the parser
// produce tokens for unsafe schemes too; we then render their label as text.
md.validateLink = () => true;

type MdToken = ReturnType<typeof md.parse>[number];

function attr(token: MdToken, name: string): string | null {
  const found = token.attrs?.find((pair) => pair[0] === name);
  if (!found) return null;
  return typeof found[1] === 'string' ? found[1] : String(found[1]);
}

/** Strictly allow only absolute http:, https: and mailto: destinations. */
export function safeTheiaHref(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > 2048) return null;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return null;
  }
  if (/\s/.test(value)) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase();
  if (scheme === 'http' || scheme === 'https') {
    return /^https?:\/\/[^/?#]+/i.test(value) ? value : null;
  }
  if (scheme === 'mailto') {
    return value.length > 'mailto:'.length ? value : null;
  }
  return null;
}

interface BlockCursor {
  index: number;
}

function readFollowingInline(tokens: MdToken[], cursor: BlockCursor): TheiaMarkdownInline[] {
  const token = tokens[cursor.index];
  if (token?.type !== 'inline') return [];
  cursor.index += 1;
  return parseInlineTokens(token.children ?? []);
}

function consume(tokens: MdToken[], cursor: BlockCursor, type: string): void {
  if (tokens[cursor.index]?.type === type) cursor.index += 1;
}

function parseBlocks(tokens: MdToken[], cursor: BlockCursor, stopType: string | null): TheiaMarkdownBlock[] {
  const blocks: TheiaMarkdownBlock[] = [];
  while (cursor.index < tokens.length) {
    const token = tokens[cursor.index];
    if (!token) break;
    if (stopType && token.type === stopType) {
      cursor.index += 1;
      break;
    }
    switch (token.type) {
      case 'heading_open': {
        const parsedLevel = Number.parseInt(token.tag.slice(1), 10);
        const level = Number.isFinite(parsedLevel) && parsedLevel >= 1 && parsedLevel <= 6 ? parsedLevel : 1;
        cursor.index += 1;
        const children = readFollowingInline(tokens, cursor);
        consume(tokens, cursor, 'heading_close');
        blocks.push({ type: 'heading', level, children });
        break;
      }
      case 'paragraph_open': {
        cursor.index += 1;
        const children = readFollowingInline(tokens, cursor);
        consume(tokens, cursor, 'paragraph_close');
        if (children.length > 0) blocks.push({ type: 'paragraph', children });
        break;
      }
      case 'fence':
      case 'code_block': {
        const info = token.info.trim();
        const language = (info.split(/\s+/)[0] ?? '').replace(/[^\w+#.-]/g, '');
        const text = token.content.replace(/\r?\n$/, '');
        blocks.push({ type: 'code_block', language, text });
        cursor.index += 1;
        break;
      }
      case 'hr': {
        blocks.push({ type: 'hr' });
        cursor.index += 1;
        break;
      }
      case 'blockquote_open': {
        cursor.index += 1;
        const children = parseBlocks(tokens, cursor, 'blockquote_close');
        blocks.push({ type: 'blockquote', children });
        break;
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const ordered = token.type === 'ordered_list_open';
        const startAttr = ordered ? Number.parseInt(attr(token, 'start') ?? '1', 10) : 1;
        const start = Number.isFinite(startAttr) && startAttr >= 1 ? startAttr : 1;
        const closeType = ordered ? 'ordered_list_close' : 'bullet_list_close';
        cursor.index += 1;
        const items: TheiaMarkdownListItem[] = [];
        while (cursor.index < tokens.length && tokens[cursor.index]?.type !== closeType) {
          const next = tokens[cursor.index];
          if (next?.type === 'list_item_open') {
            cursor.index += 1;
            items.push({ children: parseBlocks(tokens, cursor, 'list_item_close') });
          } else {
            cursor.index += 1;
          }
        }
        consume(tokens, cursor, closeType);
        blocks.push({ type: 'list', ordered, start, items });
        break;
      }
      case 'table_open': {
        cursor.index += 1;
        const header: TheiaMarkdownInline[][] = [];
        const rows: TheiaMarkdownInline[][][] = [];
        let inHead = false;
        while (cursor.index < tokens.length && tokens[cursor.index]?.type !== 'table_close') {
          const next = tokens[cursor.index];
          if (!next) break;
          if (next.type === 'thead_open') {
            inHead = true;
            cursor.index += 1;
          } else if (next.type === 'thead_close') {
            inHead = false;
            cursor.index += 1;
          } else if (next.type === 'tr_open') {
            cursor.index += 1;
            const cells: TheiaMarkdownInline[][] = [];
            while (cursor.index < tokens.length && tokens[cursor.index]?.type !== 'tr_close') {
              const cell = tokens[cursor.index];
              if (cell?.type === 'th_open' || cell?.type === 'td_open') {
                cursor.index += 1;
                const children = readFollowingInline(tokens, cursor);
                consume(tokens, cursor, cell.type === 'th_open' ? 'th_close' : 'td_close');
                cells.push(children);
              } else {
                cursor.index += 1;
              }
            }
            consume(tokens, cursor, 'tr_close');
            if (inHead) header.push(...cells);
            else rows.push(cells);
          } else {
            cursor.index += 1;
          }
        }
        consume(tokens, cursor, 'table_close');
        blocks.push({ type: 'table', header, rows });
        break;
      }
      case 'html_block': {
        const parts: string[] = [];
        while (cursor.index < tokens.length && tokens[cursor.index]?.type === 'html_block') {
          const htmlToken = tokens[cursor.index];
          if (!htmlToken) break;
          const part = htmlToken.content.replace(/\r?\n$/, '');
          if (part) parts.push(part);
          cursor.index += 1;
        }
        const text = parts.join('\n');
        if (text.trim()) blocks.push({ type: 'html', text });
        break;
      }
      case 'inline': {
        const children = parseInlineTokens(token.children ?? []);
        if (children.length > 0) blocks.push({ type: 'paragraph', children });
        cursor.index += 1;
        break;
      }
      default:
        cursor.index += 1;
        break;
    }
  }
  return blocks;
}

function parseInlineTokens(tokens: MdToken[]): TheiaMarkdownInline[] {
  return parseInlineRange(tokens, 0, null).nodes;
}

function parseInlineRange(
  tokens: MdToken[],
  start: number,
  stopType: string | null,
): { nodes: TheiaMarkdownInline[]; next: number } {
  const nodes: TheiaMarkdownInline[] = [];
  let index = start;
  while (index < tokens.length) {
    const token = tokens[index];
    if (!token) {
      index += 1;
      continue;
    }
    if (stopType && token.type === stopType) return { nodes, next: index + 1 };
    switch (token.type) {
      case 'text':
        if (token.content) nodes.push({ type: 'text', text: token.content });
        index += 1;
        break;
      case 'code_inline':
        nodes.push({ type: 'code', text: token.content });
        index += 1;
        break;
      case 'softbreak':
      case 'hardbreak':
        nodes.push({ type: 'break' });
        index += 1;
        break;
      case 'strong_open':
      case 'em_open':
      case 's_open': {
        const closeType = token.type.replace('_open', '_close');
        const inner = parseInlineRange(tokens, index + 1, closeType);
        const kind = token.type === 'strong_open' ? 'strong' : token.type === 'em_open' ? 'em' : 'strike';
        if (inner.nodes.length > 0) nodes.push({ type: kind, children: inner.nodes });
        index = inner.next;
        break;
      }
      case 'link_open': {
        const href = safeTheiaHref(attr(token, 'href'));
        const inner = parseInlineRange(tokens, index + 1, 'link_close');
        if (href) nodes.push({ type: 'link', href, children: inner.nodes });
        else nodes.push(...inner.nodes);
        index = inner.next;
        break;
      }
      case 'image': {
        const href = safeTheiaHref(attr(token, 'src'));
        const alt = token.content || inlineText(token.children);
        if (href) nodes.push({ type: 'link', href, children: [{ type: 'text', text: alt || href }] });
        else if (alt) nodes.push({ type: 'text', text: alt });
        index += 1;
        break;
      }
      case 'html_inline':
        if (token.content) nodes.push({ type: 'text', text: token.content });
        index += 1;
        break;
      default:
        index += 1;
        break;
    }
  }
  return { nodes, next: index };
}

function inlineText(tokens: MdToken[] | null | undefined): string {
  if (!tokens) return '';
  let out = '';
  for (const token of tokens) {
    if (token.type === 'text' || token.type === 'code_inline') out += token.content;
    else if (token.type === 'softbreak' || token.type === 'hardbreak') out += ' ';
    else if (token.children) out += inlineText(token.children);
  }
  return out;
}

export function parseTheiaMarkdown(text: string): TheiaMarkdownBlock[] {
  if (!text || !text.trim()) return [];
  try {
    const tokens = md.parse(text, {});
    return parseBlocks(tokens, { index: 0 }, null);
  } catch {
    const lines = text.split(/\r?\n/);
    const children: TheiaMarkdownInline[] = [];
    lines.forEach((line, index) => {
      if (index > 0) children.push({ type: 'break' });
      if (line) children.push({ type: 'text', text: line });
    });
    return children.length > 0 ? [{ type: 'paragraph', children }] : [];
  }
}
