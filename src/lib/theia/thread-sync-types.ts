// Shared types for E2EE Theia thread sync (docs/theia.md, docs/e2ee.md).
import type { THEIA_SYNC_FORMAT_VERSION, TheiaSyncServerRow } from '../../../shared/theia-sync.ts';
import type { TheiaSessionSnapshot } from './events.ts';
import type { TheiaSessionStore } from './session-store-shared.ts';

export interface TheiaSyncPlaintext {
  format: typeof THEIA_SYNC_FORMAT_VERSION;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  preview?: string;
  snapshot: TheiaSessionSnapshot;
}

export interface TheiaSyncEnvelope {
  item_key_wrapped: string;
  payload: string;
  vk_version: number;
}

export type TheiaSyncStatus = 'locked' | 'syncing' | 'synced' | 'offline' | 'stale' | 'too_large' | 'error';

export interface TheiaSyncMeta {
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  serverUpdatedAt: string;
}

export interface TheiaSyncMetaStore {
  get(threadId: string): TheiaSyncMeta | null;
  set(threadId: string, meta: TheiaSyncMeta): void;
  delete(threadId: string): void;
}

export type ListOutcome = { ok: true; rows: TheiaSyncServerRow[] } | { ok: false; status: 'offline' | 'error' };

export type PutOutcome =
  | { ok: true; updated_at: string }
  | {
      ok: false;
      status: 'offline' | 'stale' | 'conflict' | 'too_large' | 'error';
      updated_at?: string;
    };

export interface TheiaSyncThreadsOptions {
  store: TheiaSessionStore;
  vk: Uint8Array | null;
  vkVersion: number | null;
  fetchImpl?: typeof fetch;
  metaStore?: TheiaSyncMetaStore;
}

export interface TheiaSyncThreadsResult {
  status: TheiaSyncStatus;
  uploaded: number;
  downloaded: number;
  conflicts: number;
  skipped: number;
  changedIds: string[];
}

export interface TheiaPushThreadOptions {
  store: TheiaSessionStore;
  threadId: string;
  vk: Uint8Array | null;
  vkVersion: number | null;
  fetchImpl?: typeof fetch;
  metaStore?: TheiaSyncMetaStore;
  snapshot?: TheiaSessionSnapshot;
}

export interface TheiaPushThreadResult {
  status: 'locked' | 'synced' | 'stale' | 'offline' | 'too_large' | 'error';
  conflict?: boolean;
  updated_at?: string | null;
}

export interface TheiaSyncRuntimeOptions {
  fetchImpl?: typeof fetch;
  metaStore?: TheiaSyncMetaStore;
}
