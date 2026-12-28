// Flaxia Theia thread export helpers (pure, browser-agnostic).
//
// Titles/previews are derived from the append-only event log so threads stay
// named after their first user message until the user renames them. JSON and
// Markdown exports are plain strings built here and downloaded by the UI.
import { buildTheiaTranscript } from './chat-transcript.ts';
import type { TheiaSessionEvent, TheiaSessionSnapshot } from './events.ts';
import type { TheiaThreadMeta } from './session-store.ts';

export const DEFAULT_THREAD_TITLE = 'Main chat';

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function truncate(value: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (value.length <= maxLength) return value;
  if (maxLength === 1) return '…';
  return `${value.slice(0, maxLength - 1).trimEnd()}…`;
}

export function deriveThreadTitle(
  events: readonly TheiaSessionEvent[],
  fallback: string = DEFAULT_THREAD_TITLE,
  maxLength = 48,
): string {
  for (const event of events) {
    if (event.type !== 'user/message') continue;
    const text = collapseWhitespace(event.text ?? '');
    if (text) return truncate(text, maxLength);
  }
  return truncate(collapseWhitespace(fallback), maxLength) || fallback;
}

export function deriveThreadPreview(events: readonly TheiaSessionEvent[], maxLength = 80): string {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    if (event.type !== 'user/message' && event.type !== 'assistant/message') continue;
    const text = collapseWhitespace(event.text ?? '');
    if (text) return truncate(text, maxLength);
  }
  return '';
}

export function suggestForkTitle(title: string, suffix = ' (copy)'): string {
  const base = collapseWhitespace(title) || DEFAULT_THREAD_TITLE;
  return `${base}${suffix}`;
}

export interface ThreadExportInput {
  meta: TheiaThreadMeta;
  snapshot: TheiaSessionSnapshot;
  exportedAt?: number;
}

function isoOrFallback(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return 'unknown';
  try {
    return new Date(timestamp).toISOString();
  } catch {
    return 'unknown';
  }
}

function threadDisplayTitle(meta: TheiaThreadMeta): string {
  return collapseWhitespace(meta.title) || DEFAULT_THREAD_TITLE;
}

export function buildThreadJsonExport({ meta, snapshot, exportedAt = Date.now() }: ThreadExportInput): string {
  return JSON.stringify(
    {
      exportedAt: isoOrFallback(exportedAt),
      thread: {
        id: meta.id,
        title: threadDisplayTitle(meta),
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        archived: meta.archived,
        ...(meta.preview ? { preview: meta.preview } : {}),
      },
      snapshot: {
        formatVersion: snapshot.formatVersion,
        events: snapshot.events.map((event) => ({ ...event })),
      },
    },
    null,
    2,
  );
}

export function buildThreadMarkdownExport({ meta, snapshot, exportedAt = Date.now() }: ThreadExportInput): string {
  const lines: string[] = [];
  lines.push(`# ${threadDisplayTitle(meta)}`);
  lines.push('');
  lines.push(`- Thread ID: \`${meta.id}\``);
  lines.push(`- Created: ${isoOrFallback(meta.createdAt)}`);
  lines.push(`- Updated: ${isoOrFallback(meta.updatedAt)}`);
  lines.push(`- Archived: ${meta.archived ? 'yes' : 'no'}`);
  lines.push(`- Exported: ${isoOrFallback(exportedAt)}`);
  lines.push('');

  const entries = buildTheiaTranscript(snapshot.events);
  if (entries.length === 0) {
    lines.push('_No messages._');
    lines.push('');
    return lines.join('\n');
  }

  for (const entry of entries) {
    if (entry.role === 'user') {
      lines.push('**You**');
      lines.push('');
      lines.push(entry.text);
    } else if (entry.role === 'assistant') {
      lines.push('**Theia**');
      lines.push('');
      lines.push(entry.text);
    } else if (entry.role === 'tool') {
      const status = entry.status === 'error' ? 'error' : entry.status === 'pending' ? 'pending' : 'ok';
      lines.push(`**Tool: ${entry.text}** (${status})`);
      if (entry.argsDetail) {
        lines.push('');
        lines.push('```json');
        lines.push(entry.argsDetail);
        lines.push('```');
      }
      if (entry.detail) {
        lines.push('');
        lines.push('```');
        lines.push(entry.detail);
        lines.push('```');
      }
    } else {
      const decision = entry.decision ? ` (${entry.decision})` : '';
      lines.push(`**Approval${decision}**`);
      lines.push('');
      lines.push(entry.text);
      if (entry.detail) {
        lines.push('');
        lines.push('```');
        lines.push(entry.detail);
        lines.push('```');
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function threadExportFilename(meta: TheiaThreadMeta, extension: 'json' | 'md'): string {
  const slug =
    threadDisplayTitle(meta)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'theia-thread';
  const idPart = meta.id.replace(/[^\p{L}\p{N}]+/gu, '').slice(-8) || 'thread';
  return `${slug}-${idPart}.${extension}`;
}
