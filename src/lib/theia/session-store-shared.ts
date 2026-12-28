// Shared types and helpers for the Theia session persistence plugins.
import {
  SessionLog,
  THEIA_SESSION_FORMAT_VERSION,
  type TheiaSessionEvent,
  type TheiaSessionSnapshot,
} from './events.ts';
import { DEFAULT_THREAD_TITLE, deriveThreadPreview, deriveThreadTitle } from './thread-export.ts';

export const THEIA_STORE_DB_NAME = 'flaxia_theia';
export const THEIA_STORE_DB_VERSION = 1;
export const THEIA_SESSIONS_STORE = 'sessions';
export const THEIA_EVENTS_STORE = 'session_events';
export const ACTIVE_THREAD_STORAGE_KEY = 'flaxia.theia.activeThreadId';

export interface TheiaThreadMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  preview?: string;
}

export interface TheiaThreadExportData {
  meta: TheiaThreadMeta;
  snapshot: TheiaSessionSnapshot;
}

export interface CreateTheiaThreadInput {
  id?: string;
  title?: string;
  snapshot?: TheiaSessionSnapshot | SessionLog;
  now?: number;
}

export interface ForkTheiaThreadOptions {
  id?: string;
  title?: string;
  now?: number;
}

/** Optional metadata overrides used when adopting a remote synced thread. */
export interface TheiaSaveMetaOptions {
  title?: string;
  createdAt?: number;
  updatedAt?: number;
  archived?: boolean;
}

export interface TheiaSessionStore {
  list(options?: { includeArchived?: boolean }): Promise<TheiaThreadMeta[]>;
  get(threadId: string): Promise<TheiaThreadMeta | null>;
  create(input?: CreateTheiaThreadInput): Promise<TheiaThreadMeta>;
  load(threadId: string): Promise<TheiaSessionSnapshot | null>;
  save(threadId: string, snapshot: TheiaSessionSnapshot | SessionLog, options?: TheiaSaveMetaOptions): Promise<void>;
  rename(threadId: string, title: string): Promise<TheiaThreadMeta | null>;
  archive(threadId: string, archived?: boolean): Promise<TheiaThreadMeta | null>;
  delete(threadId: string): Promise<boolean>;
  fork(threadId: string, options?: ForkTheiaThreadOptions): Promise<TheiaThreadMeta | null>;
  export(threadId: string): Promise<TheiaThreadExportData | null>;
}

export interface StoredEventRecord {
  id: string;
  threadId: string;
  formatVersion: number;
  snapshot: string;
  quarantined?: boolean;
  originalId?: string;
  quarantinedAt?: number;
}

let fallbackIdCounter = 0;

export function eventRecordId(threadId: string): string {
  return `${threadId}:${THEIA_SESSION_FORMAT_VERSION}`;
}

export function createThreadId(now: number): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `th_${cryptoObj.randomUUID()}`;
  }
  fallbackIdCounter += 1;
  return `th_${now.toString(36)}_${fallbackIdCounter}`;
}

export function cloneMeta(meta: TheiaThreadMeta): TheiaThreadMeta {
  return { ...meta };
}

export function isSessionLog(value: TheiaSessionSnapshot | SessionLog): value is SessionLog {
  return value instanceof SessionLog;
}

export function serializeSnapshot(input: TheiaSessionSnapshot | SessionLog): string {
  const snapshot = isSessionLog(input) ? input.toSnapshot() : input;
  // Source of truth for format validation and event invariants.
  const validated = SessionLog.fromSnapshot(snapshot).toSnapshot();
  return JSON.stringify(validated);
}

export function emptySnapshotJson(): string {
  return JSON.stringify({
    formatVersion: THEIA_SESSION_FORMAT_VERSION,
    events: [] satisfies TheiaSessionEvent[],
  });
}

/** Parse and validate a stored snapshot string; returns null when corrupted. */
export function parseStoredSnapshot(raw: unknown): TheiaSessionSnapshot | null {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return SessionLog.fromSnapshot(value).toSnapshot();
  } catch {
    return null;
  }
}

export function normalizeCreateTitle(title: string | undefined): string {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  return trimmed || DEFAULT_THREAD_TITLE;
}

export function buildMeta(
  existing: TheiaThreadMeta | null,
  threadId: string,
  events: readonly TheiaSessionEvent[],
  now: number,
  options: TheiaSaveMetaOptions = {},
): TheiaThreadMeta {
  const preview = deriveThreadPreview(events);
  const base = existing ?? {
    id: threadId,
    title: deriveThreadTitle(events, DEFAULT_THREAD_TITLE),
    createdAt: now,
    updatedAt: now,
    archived: false,
  };
  const title = options.title !== undefined ? normalizeCreateTitle(options.title) : base.title;
  return {
    id: base.id,
    title,
    createdAt: options.createdAt ?? base.createdAt,
    updatedAt: options.updatedAt ?? now,
    archived: options.archived ?? base.archived,
    ...(preview ? { preview } : {}),
  };
}

export function sortThreads(threads: TheiaThreadMeta[]): TheiaThreadMeta[] {
  return threads.sort((a, b) => b.updatedAt - a.updatedAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}
