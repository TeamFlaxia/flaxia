// Flaxia Theia thinking detail: turns one thinking-timeline item (tool args +
// output) into a structured, safe-to-render detail view (shell output, code,
// search results, images or plain text). Pure and defensive: unknown shapes
// fall back to pretty JSON instead of throwing.
import { extractTheiaThinkInput, type TheiaThinkItem } from './thinking-timeline.ts';

export interface TheiaThinkSearchResult {
  title: string;
  url: string | null;
  snippet: string;
}

export interface TheiaThinkImage {
  src: string;
  alt: string;
}

export type TheiaThinkDetail =
  | {
      kind: 'shell';
      command: string | null;
      stdout: string;
      stderr: string;
      exitCode: number | null;
      timedOut?: boolean;
    }
  | { kind: 'code'; text: string; language?: string }
  | { kind: 'search'; results: TheiaThinkSearchResult[] }
  | { kind: 'image'; images: TheiaThinkImage[]; text?: string }
  | { kind: 'text'; text: string; markdown?: boolean };

export interface TheiaThinkDetailOptions {
  liveThinking?: string;
}

interface ParsedDetail {
  parsed: boolean;
  value: unknown;
}

const MAX_DETAIL_CHARS = 16_000;
const SNIPPET_MAX_CHARS = 240;
const MAX_SEARCH_RESULTS = 5;
const MAX_IMAGES = 4;
const MAX_IMAGE_WALK_DEPTH = 4;
const MAX_WALK_DEPTH = 6;

const SEARCH_ARRAY_KEYS = ['results', 'items', 'hits', 'entries', 'documents', 'data', 'value', 'web'];
const SEARCH_TITLE_KEYS = ['title', 'name', 'heading', 'text'];
const SEARCH_URL_KEYS = ['url', 'link', 'href', 'source'];
const SEARCH_SNIPPET_KEYS = ['snippet', 'description', 'content', 'summary', 'text', 'excerpt'];
const SHELL_KEYS = ['stdout', 'stderr', 'exitCode'];
const READ_KEYS = ['content', 'contents', 'text', 'output'];
const IMAGE_SRC_FIELDS = ['image', 'imageUrl', 'image_url', 'src', 'url', 'path'];
const IMAGE_ALT_FIELDS = ['alt', 'caption', 'title', 'prompt', 'name'];
const IMAGE_MIME_FIELDS = ['mimeType', 'mime_type', 'media_type', 'mediaType'];
const IMAGE_DATA_FIELDS = ['data', 'base64'];

const IMAGE_DATA_URL = /^data:image\/[a-z0-9.+-]+;base64,/i;
// Same-origin root-relative path only: a single leading slash, not `//` or `/\`.
const IMAGE_ROOT_PATH = /^\/(?![/\\])[^\s]*$/;

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: 'ts',
  tsx: 'tsx',
  js: 'js',
  jsx: 'jsx',
  json: 'json',
  md: 'md',
  css: 'css',
  html: 'html',
  svelte: 'svelte',
  sh: 'sh',
  py: 'py',
  rs: 'rs',
  toml: 'toml',
  yaml: 'yaml',
  yml: 'yaml',
  sql: 'sql',
  txt: 'txt',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(text: string | undefined): ParsedDetail {
  if (typeof text !== 'string' || !text.trim()) return { parsed: false, value: undefined };
  try {
    return { parsed: true, value: JSON.parse(text) };
  } catch {
    return { parsed: false, value: undefined };
  }
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function stringifyJson(value: unknown): string {
  try {
    const json = JSON.stringify(value, null, 2);
    return typeof json === 'string' ? truncate(json, MAX_DETAIL_CHARS) : truncate(String(value), MAX_DETAIL_CHARS);
  } catch {
    return truncate(String(value), MAX_DETAIL_CHARS);
  }
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return '';
}

function hasShellKeys(record: Record<string, unknown>): boolean {
  return SHELL_KEYS.some((key) => key in record);
}

function hasReadKeys(record: Record<string, unknown>): boolean {
  return READ_KEYS.some((key) => typeof record[key] === 'string');
}

function buildShellDetail(item: TheiaThinkItem, detail: ParsedDetail): TheiaThinkDetail | null {
  let command: string | null = extractTheiaThinkInput('bash', item.argsDetail) || null;
  let stdout = '';
  let stderr = '';
  let exitCode: number | null = null;
  let timedOut = false;
  let sawObject = false;
  if (detail.parsed && isRecord(detail.value) && hasShellKeys(detail.value)) {
    sawObject = true;
    const record = detail.value;
    stdout = firstText(record.stdout, record.output, record.text);
    stderr = firstText(record.stderr);
    if (typeof record.exitCode === 'number' && Number.isFinite(record.exitCode)) exitCode = record.exitCode;
    timedOut = record.timedOut === true;
    if (!command) {
      const inlineCommand = firstText(record.command, record.cmd);
      if (inlineCommand) command = collapse(inlineCommand);
    }
  } else if (typeof item.detail === 'string' && item.detail.trim()) {
    stdout = item.detail;
  }
  if (!sawObject && !command && !item.detail?.trim()) return null;
  return {
    kind: 'shell',
    command,
    stdout,
    stderr,
    exitCode,
    ...(timedOut ? { timedOut: true } : {}),
  };
}

function extractReadText(value: unknown, depth: number): string | null {
  if (depth > MAX_WALK_DEPTH || value == null) return null;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const entry of value) {
      if (entry == null) continue;
      const text = extractReadText(entry, depth + 1);
      if (text !== null) parts.push(text);
    }
    return parts.length > 0 ? parts.join('\n') : null;
  }
  if (!isRecord(value)) return null;
  if (value.type === 'image') return null;
  if (value.type === 'text' && typeof value.text === 'string') return value.text;
  for (const key of READ_KEYS) {
    if (key in value) {
      const text = extractReadText(value[key], depth + 1);
      if (text !== null) return text;
    }
  }
  return null;
}

function guessLanguageFromPath(path: string): string | undefined {
  const clean = path.trim().split(/[?#]/, 1)[0] ?? '';
  const base = clean.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return undefined;
  return LANGUAGE_BY_EXTENSION[base.slice(dot + 1).toLowerCase()];
}

function buildCodeDetail(item: TheiaThinkItem, detail: ParsedDetail): TheiaThinkDetail | null {
  if (item.detail === undefined) return null;
  let text: string | null = null;
  if (detail.parsed) text = extractReadText(detail.value, 0);
  if (text === null) {
    if (detail.parsed && (isRecord(detail.value) || Array.isArray(detail.value))) {
      text = stringifyJson(detail.value);
    } else {
      text = item.detail;
    }
  }
  const path = extractTheiaThinkInput('read', item.argsDetail);
  const language = path ? guessLanguageFromPath(path) : undefined;
  return { kind: 'code', text, ...(language ? { language } : {}) };
}

function locateSearchArray(value: unknown, depth: number): unknown[] | null {
  if (depth > MAX_IMAGE_WALK_DEPTH || value == null) return null;
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return null;
  for (const key of SEARCH_ARRAY_KEYS) {
    const entry = value[key];
    if (Array.isArray(entry)) return entry;
    if (isRecord(entry)) {
      const nested = locateSearchArray(entry, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function searchField(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function mapSearchResult(value: unknown): TheiaThinkSearchResult | null {
  if (!isRecord(value)) return null;
  const rawTitle = searchField(value, SEARCH_TITLE_KEYS);
  const rawUrl = searchField(value, SEARCH_URL_KEYS);
  const rawSnippet = searchField(value, SEARCH_SNIPPET_KEYS);
  if (rawTitle === undefined && rawUrl === undefined && rawSnippet === undefined) return null;
  const url = rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : null;
  return {
    title: rawTitle ? truncate(collapse(rawTitle), SNIPPET_MAX_CHARS) : '(no title)',
    url,
    snippet: rawSnippet ? truncate(collapse(rawSnippet), SNIPPET_MAX_CHARS) : '',
  };
}

function buildSearchDetail(item: TheiaThinkItem, detail: ParsedDetail): TheiaThinkDetail | null {
  if (detail.parsed) {
    const rawResults = locateSearchArray(detail.value, 0);
    if (rawResults) {
      const results: TheiaThinkSearchResult[] = [];
      for (const entry of rawResults) {
        if (results.length >= MAX_SEARCH_RESULTS) break;
        const mapped = mapSearchResult(entry);
        if (mapped) results.push(mapped);
      }
      if (results.length > 0) return { kind: 'search', results };
    }
  }
  if (typeof item.detail === 'string' && item.detail.trim()) {
    return { kind: 'text', text: truncate(item.detail, MAX_DETAIL_CHARS) };
  }
  return null;
}

function isSafeImageSrc(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < 2 || trimmed.length > 4_000_000) return false;
  // Under `/theia` COOP/COEP blocks arbitrary remote images, so only inline
  // data URLs and same-origin root-relative paths are rendered.
  return IMAGE_DATA_URL.test(trimmed) || IMAGE_ROOT_PATH.test(trimmed);
}

function pickAlt(record: Record<string, unknown>): string {
  for (const key of IMAGE_ALT_FIELDS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return truncate(collapse(value), 120);
  }
  return 'image';
}

function imageFromMime(record: Record<string, unknown>, fallbackAlt?: string): TheiaThinkImage | null {
  let mime: string | undefined;
  for (const key of IMAGE_MIME_FIELDS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().toLowerCase().startsWith('image/')) {
      mime = value.trim();
      break;
    }
  }
  if (!mime) return null;
  let data: string | undefined;
  for (const key of IMAGE_DATA_FIELDS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) {
      data = value;
      break;
    }
  }
  if (!data) return null;
  const trimmed = data.trim();
  const src = trimmed.startsWith('data:')
    ? trimmed.replace(/\s+/g, '')
    : `data:${mime};base64,${trimmed.replace(/\s+/g, '')}`;
  if (!IMAGE_DATA_URL.test(src)) return null;
  return { src, alt: fallbackAlt ?? pickAlt(record) };
}

function imageFromBlock(record: Record<string, unknown>): TheiaThinkImage | null {
  if (record.type !== 'image') return null;
  const source = record.source;
  if (isRecord(source)) {
    const fromMime = imageFromMime(source, pickAlt(record));
    if (fromMime) return fromMime;
    const sourceUrl = source.url ?? source.image_url ?? source.imageUrl;
    if (isSafeImageSrc(sourceUrl)) return { src: sourceUrl.trim(), alt: pickAlt(record) };
  }
  for (const key of IMAGE_SRC_FIELDS) {
    const candidate = record[key];
    if (isSafeImageSrc(candidate)) return { src: candidate.trim(), alt: pickAlt(record) };
  }
  return null;
}

function addImage(out: TheiaThinkImage[], seen: Set<string>, image: TheiaThinkImage): void {
  if (out.length >= MAX_IMAGES || seen.has(image.src)) return;
  seen.add(image.src);
  out.push(image);
}

function collectImages(value: unknown, out: TheiaThinkImage[], seen: Set<string>, depth: number): void {
  if (depth > MAX_IMAGE_WALK_DEPTH || out.length >= MAX_IMAGES || value == null) return;
  if (Array.isArray(value)) {
    for (const entry of value.slice(0, 16)) {
      collectImages(entry, out, seen, depth + 1);
      if (out.length >= MAX_IMAGES) return;
    }
    return;
  }
  if (!isRecord(value)) return;
  const block = imageFromBlock(value);
  if (block) addImage(out, seen, block);
  const mime = imageFromMime(value);
  if (mime) addImage(out, seen, mime);
  for (const key of IMAGE_SRC_FIELDS) {
    const candidate = value[key];
    if (isSafeImageSrc(candidate)) addImage(out, seen, { src: candidate.trim(), alt: pickAlt(value) });
  }
  for (const entry of Object.values(value)) {
    if (out.length >= MAX_IMAGES) return;
    if (isRecord(entry) || Array.isArray(entry)) collectImages(entry, out, seen, depth + 1);
  }
}

function collectDetailImages(item: TheiaThinkItem, detail: ParsedDetail): TheiaThinkImage[] {
  const out: TheiaThinkImage[] = [];
  const seen = new Set<string>();
  if (detail.parsed) collectImages(detail.value, out, seen, 0);
  else if (isSafeImageSrc(item.detail)) addImage(out, seen, { src: item.detail.trim(), alt: 'image' });
  const args = parseJson(item.argsDetail);
  if (args.parsed) collectImages(args.value, out, seen, 0);
  else if (isSafeImageSrc(item.argsDetail)) addImage(out, seen, { src: item.argsDetail.trim(), alt: 'image' });
  return out;
}

function imageAccompanyingText(detail: ParsedDetail): string | undefined {
  if (!detail.parsed || !isRecord(detail.value)) return undefined;
  for (const key of ['text', 'output', 'description']) {
    const value = detail.value[key];
    if (typeof value === 'string' && value.trim()) return truncate(value, MAX_DETAIL_CHARS);
  }
  return undefined;
}

function displayJsonText(text: string): string {
  const parsed = parseJson(text);
  if (parsed.parsed && (isRecord(parsed.value) || Array.isArray(parsed.value))) return stringifyJson(parsed.value);
  if (parsed.parsed && typeof parsed.value === 'string') return truncate(parsed.value, MAX_DETAIL_CHARS);
  return truncate(text, MAX_DETAIL_CHARS);
}

function fallbackDetail(item: TheiaThinkItem, detail: ParsedDetail): TheiaThinkDetail | null {
  if (typeof item.detail === 'string' && item.detail.trim()) {
    if (detail.parsed && (isRecord(detail.value) || Array.isArray(detail.value))) {
      return { kind: 'text', text: stringifyJson(detail.value) };
    }
    return { kind: 'text', text: truncate(item.detail, MAX_DETAIL_CHARS) };
  }
  if (typeof item.argsDetail === 'string' && item.argsDetail.trim()) {
    return { kind: 'text', text: displayJsonText(item.argsDetail) };
  }
  return null;
}

function approvalDetail(item: TheiaThinkItem): TheiaThinkDetail | null {
  const text = item.detail ?? item.argsDetail;
  if (typeof text !== 'string' || !text.trim()) return null;
  return { kind: 'text', text: truncate(text, MAX_DETAIL_CHARS), markdown: false };
}

function imageDetail(item: TheiaThinkItem, detail: ParsedDetail): TheiaThinkDetail | null {
  const images = collectDetailImages(item, detail);
  if (images.length === 0) return null;
  const text = imageAccompanyingText(detail);
  return { kind: 'image', images, ...(text ? { text } : {}) };
}

/**
 * Build the expandable detail for one thinking-timeline item. The live
 * "thinking now" row renders streamed model reasoning as markdown; tools map
 * to shell output, code, search results or images; unknown shapes fall back to
 * pretty-printed text.
 */
export function buildTheiaThinkDetail(
  item: TheiaThinkItem,
  options: TheiaThinkDetailOptions = {},
): TheiaThinkDetail | null {
  if (item.live) {
    const thinking = options.liveThinking;
    if (typeof thinking !== 'string' || !thinking.trim()) return null;
    return { kind: 'text', text: thinking, markdown: true };
  }
  if (item.kind === 'approval') return approvalDetail(item);
  const detail = parseJson(item.detail);
  const category = item.category;
  if (category === 'bash') return buildShellDetail(item, detail);
  if (category === 'read') return buildCodeDetail(item, detail);
  if (category === 'search') return buildSearchDetail(item, detail);
  if (category === 'image') return imageDetail(item, detail) ?? fallbackDetail(item, detail);
  if (detail.parsed && isRecord(detail.value) && hasShellKeys(detail.value)) {
    return buildShellDetail(item, detail);
  }
  if (detail.parsed && isRecord(detail.value) && hasReadKeys(detail.value)) {
    return buildCodeDetail(item, detail);
  }
  if (detail.parsed && locateSearchArray(detail.value, 0) !== null) {
    return buildSearchDetail(item, detail);
  }
  const images = imageDetail(item, detail);
  if (images) return images;
  return fallbackDetail(item, detail);
}
