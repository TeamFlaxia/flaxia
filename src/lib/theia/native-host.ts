// Browser-side adapter for the native Theia kernel host process.
//
// The Tauri/Capacitor native compute bridge starts a Node 26 process that runs
// unkernel/node and exposes a line-oriented JSON protocol over its stdin and
// stdout. This module turns that protocol into the same TheiaKernel shape the
// browser runtime uses, so the rest of Flaxia Theia does not know which side
// the kernel runs on.
import type { SupportReport } from 'unkernel/web';
import { API_ORIGIN } from '../native-api.ts';
import type { NativeComputeBridge } from '../native-compute.ts';
import { encodeHostRequest, type HostRpcError, parseHostLine, toHostRpcError } from './host-protocol.ts';
import type { TheiaExecOptions, TheiaExecResult, TheiaKernel, TheiaPty, TheiaSpawnOptions } from './kernel-types.ts';

export interface NativeTheiaHostOptions {
  bridge: NativeComputeBridge;
  accountId: string;
  imageUrl: string;
  wispServers: string[];
  memoryMiB: number;
  cpus: number;
  diskName: string;
  diskVersion: string;
  diskBytes: number;
  onProgress?: (progress: unknown) => void;
  onLog?: (line: string) => void;
}

export type NativeTheiaBootOutcome =
  | { kind: 'unsupported'; support: SupportReport }
  | { kind: 'ready'; support: SupportReport; kernel: TheiaKernel; dispose(): Promise<void> };

interface HostSession {
  request<T>(method: string, params?: unknown): Promise<T>;
  dispose(): Promise<void>;
}

interface PtyChannel {
  controller: ReadableStreamDefaultController<Uint8Array> | null;
  closed: boolean;
}

interface BootResult {
  support?: unknown;
  cmdline?: unknown;
}

export function resolveNativeImageUrl(imageUrl: string, apiOrigin = API_ORIGIN): string {
  const trimmed = imageUrl.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const origin = apiOrigin.replace(/\/+$/, '');
  if (trimmed.startsWith('/')) return `${origin}${trimmed}`;
  return `${origin}/${trimmed.replace(/^\/+/, '')}`;
}

/** True when a native disk reset failed because the kernel is still running. */
export function isNativeTheiaRunningError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (/running/i.test(error.message)) return true;
  return (error as Error & { code?: unknown }).code === 'running';
}

function rpcError(error: HostRpcError): Error & { code?: string; support?: unknown } {
  const result = new Error(error.message) as Error & { code?: string; support?: unknown };
  if (error.code) result.code = error.code;
  if (error.support !== undefined) result.support = error.support;
  return result;
}

function normalizeSupport(value: unknown): SupportReport | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.ok !== 'boolean') return null;
  const problems = Array.isArray(record.problems)
    ? record.problems.filter((entry): entry is string => typeof entry === 'string')
    : [];
  return {
    ok: record.ok,
    wasm: record.wasm === true,
    bigint: record.bigint === true,
    jspi: record.jspi === true,
    memory64: record.memory64 === true,
    problems,
  };
}

function defaultSupport(): SupportReport {
  return { ok: true, wasm: true, bigint: true, jspi: true, memory64: false, problems: [] };
}

function toText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return '';
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function enqueueChunk(channel: PtyChannel, bytes: Uint8Array): void {
  if (channel.closed || !channel.controller) return;
  try {
    channel.controller.enqueue(bytes);
  } catch {
    channel.closed = true;
  }
}

function closeChannel(channel: PtyChannel): void {
  if (channel.closed) return;
  channel.closed = true;
  if (!channel.controller) return;
  try {
    channel.controller.close();
  } catch {
    // The stream was cancelled or already closed.
  }
}

async function openHostSession(
  bridge: NativeComputeBridge,
  onEvent: (event: string, data: unknown) => void,
): Promise<HostSession> {
  let nextId = 0;
  let closed = false;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  const rejectPending = (error: HostRpcError) => {
    if (pending.size === 0) return;
    const entries = [...pending.values()];
    pending.clear();
    for (const entry of entries) entry.reject(rpcError(error));
  };

  const unsubscribe = await bridge.onUnkernelLine((line) => {
    if (closed) return;
    const message = parseHostLine(line);
    if (!message) {
      if (line.trim()) onEvent('log', line);
      return;
    }
    if ('id' in message) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.error) entry.reject(rpcError(message.error));
      else entry.resolve(message.result);
      return;
    }
    if (message.event === 'host-eof') {
      rejectPending({ code: 'host-eof', message: 'The native kernel host stopped unexpectedly' });
      onEvent('host-eof', message.data);
      return;
    }
    onEvent(message.event, message.data);
  });

  const request = <T>(method: string, params?: unknown): Promise<T> => {
    if (closed) return Promise.reject(new Error('Native kernel session closed'));
    const id = ++nextId;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: (value) => resolve(value as T), reject });
      void bridge.unkernelRequest(encodeHostRequest(id, method, params)).catch((error) => {
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        entry.reject(rpcError(toHostRpcError(error)));
      });
    });
  };

  const dispose = async () => {
    if (closed) return;
    closed = true;
    rejectPending({ message: 'Native kernel session closed' });
    try {
      await unsubscribe();
    } catch {
      // The listener is already gone.
    }
  };

  return { request, dispose };
}

export async function bootNativeTheiaHost(options: NativeTheiaHostOptions): Promise<NativeTheiaBootOutcome | null> {
  const status = await options.bridge.status().catch(() => null);
  if (!status?.unkernel.available) return null;
  await options.bridge.unkernelStart();

  const ptys = new Map<number, PtyChannel>();
  const earlyPty = new Map<number, Uint8Array[]>();
  const endedPtys = new Set<number>();
  let exitedSettled = false;
  let resolveExited: (value?: unknown) => void = () => {};
  const exited = new Promise<unknown>((resolve) => {
    resolveExited = resolve;
  });
  const settleExited = (value?: unknown) => {
    if (exitedSettled) return;
    exitedSettled = true;
    resolveExited(value);
  };
  const closeAllPtys = () => {
    for (const [id, channel] of [...ptys.entries()]) {
      ptys.delete(id);
      closeChannel(channel);
    }
    earlyPty.clear();
    endedPtys.clear();
  };

  let activeSession: HostSession | null = null;
  const dispatchEvent = (event: string, data: unknown) => {
    if (event === 'progress') {
      options.onProgress?.(data);
      return;
    }
    if (event === 'log') {
      options.onLog?.(typeof data === 'string' ? data : String(data ?? ''));
      return;
    }
    if (event === 'exited') {
      settleExited(data);
      return;
    }
    if (event === 'host-eof') {
      closeAllPtys();
      settleExited(undefined);
      if (activeSession) void activeSession.dispose();
      return;
    }
    if (event === 'pty-output') {
      const record = data && typeof data === 'object' ? (data as { ptyId?: unknown; data?: unknown }) : null;
      const ptyId = record && typeof record.ptyId === 'number' ? record.ptyId : -1;
      const encoded = record && typeof record.data === 'string' ? record.data : '';
      if (ptyId < 0 || !encoded) return;
      const bytes = base64ToBytes(encoded);
      const channel = ptys.get(ptyId);
      if (channel) {
        enqueueChunk(channel, bytes);
      } else {
        const buffered = earlyPty.get(ptyId);
        if (buffered) buffered.push(bytes);
        else earlyPty.set(ptyId, [bytes]);
      }
      return;
    }
    if (event === 'pty-exit') {
      const record = data && typeof data === 'object' ? (data as { ptyId?: unknown }) : null;
      const ptyId = record && typeof record.ptyId === 'number' ? record.ptyId : -1;
      if (ptyId < 0) return;
      const channel = ptys.get(ptyId);
      if (channel) {
        ptys.delete(ptyId);
        closeChannel(channel);
      } else {
        endedPtys.add(ptyId);
      }
      return;
    }
  };

  let host: HostSession;
  try {
    host = await openHostSession(options.bridge, dispatchEvent);
  } catch (error) {
    throw rpcError(toHostRpcError(error));
  }
  activeSession = host;

  let bootResult: BootResult;
  try {
    const raw = await host.request<unknown>('boot', {
      accountId: options.accountId,
      diskName: options.diskName,
      diskVersion: options.diskVersion,
      diskBytes: options.diskBytes,
      imageUrl: resolveNativeImageUrl(options.imageUrl, API_ORIGIN),
      wispServers: options.wispServers,
      memoryMiB: options.memoryMiB,
      cpus: options.cpus,
    });
    bootResult = raw && typeof raw === 'object' ? (raw as BootResult) : {};
  } catch (error) {
    const failure = toHostRpcError(error);
    if (failure.code === 'unsupported') {
      const support = normalizeSupport(failure.support) ?? {
        ok: false,
        wasm: true,
        bigint: true,
        jspi: false,
        memory64: false,
        problems: failure.message ? [failure.message] : ['Native kernel support is unavailable.'],
      };
      activeSession = null;
      await host.dispose();
      return { kind: 'unsupported', support };
    }
    activeSession = null;
    await host.dispose();
    throw rpcError(failure);
  }

  const support = normalizeSupport(bootResult.support) ?? defaultSupport();
  if (!support.ok) {
    activeSession = null;
    await host.dispose();
    return { kind: 'unsupported', support };
  }

  const createPtyStream = (ptyId: number): ReadableStream<Uint8Array> => {
    const channel: PtyChannel = { controller: null, closed: false };
    return new ReadableStream<Uint8Array>({
      start(controller) {
        channel.controller = controller;
        ptys.set(ptyId, channel);
        const buffered = earlyPty.get(ptyId);
        earlyPty.delete(ptyId);
        if (buffered) {
          for (const bytes of buffered) enqueueChunk(channel, bytes);
        }
        if (endedPtys.delete(ptyId)) {
          ptys.delete(ptyId);
          closeChannel(channel);
        }
      },
      cancel() {
        channel.closed = true;
        if (ptys.get(ptyId) === channel) ptys.delete(ptyId);
        void host.request('pty-close', { ptyId }).catch(() => {});
      },
    });
  };

  const spawnPty = async (
    command?: string,
    args?: string[],
    spawnOptions: TheiaSpawnOptions = {},
  ): Promise<TheiaPty> => {
    const params: Record<string, unknown> = {
      command: command && command.trim() ? command : 'sh',
      args: Array.isArray(args) ? args.map(String) : [],
    };
    if (spawnOptions.cols !== undefined) params.cols = spawnOptions.cols;
    if (spawnOptions.rows !== undefined) params.rows = spawnOptions.rows;
    if (spawnOptions.timeout !== undefined) params.timeout = spawnOptions.timeout;
    if (spawnOptions.user !== undefined) params.user = spawnOptions.user;
    const result = await host.request<{ ptyId?: unknown } | null>('spawn', params);
    const ptyId = result && typeof result.ptyId === 'number' && Number.isFinite(result.ptyId) ? result.ptyId : -1;
    if (ptyId < 0) throw new Error('The native kernel host did not return a pty.');
    return {
      output: createPtyStream(ptyId),
      async write(data) {
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
        await host.request('pty-write', { ptyId, data: bytesToBase64(bytes) });
      },
      resize(cols, rows) {
        void host.request('pty-resize', { ptyId, cols, rows }).catch((error) => {
          options.onLog?.(`pty resize failed: ${toHostRpcError(error).message}`);
        });
      },
      async close() {
        try {
          await host.request('pty-close', { ptyId });
        } catch {
          // The pty is already gone.
        }
        const active = ptys.get(ptyId);
        ptys.delete(ptyId);
        endedPtys.delete(ptyId);
        earlyPty.delete(ptyId);
        if (active) closeChannel(active);
      },
    };
  };

  const kernel: TheiaKernel = {
    cmdline: typeof bootResult.cmdline === 'string' ? bootResult.cmdline : '',
    exited,
    async exec(file: string, args?: string[], execOptions: TheiaExecOptions = {}): Promise<TheiaExecResult> {
      const params: Record<string, unknown> = {
        file,
        args: Array.isArray(args) ? args.map(String) : [],
      };
      if (execOptions.user !== undefined) params.user = execOptions.user;
      if (execOptions.timeout !== undefined) params.timeout = execOptions.timeout;
      if (execOptions.encoding !== undefined) params.encoding = execOptions.encoding;
      const raw = await host.request<Record<string, unknown> | null>('exec', params);
      const result = raw && typeof raw === 'object' ? raw : {};
      return {
        exitCode: typeof result.exitCode === 'number' ? result.exitCode : null,
        signal: typeof result.signal === 'number' ? result.signal : null,
        stdout: toText(result.stdout),
        stderr: toText(result.stderr),
      };
    },
    spawn: spawnPty,
    async sync(syncOptions?: { timeout?: number }): Promise<unknown> {
      const params: Record<string, unknown> = {};
      if (syncOptions?.timeout !== undefined) params.timeout = syncOptions.timeout;
      const raw = await host.request<unknown>('sync', params);
      if (raw && typeof raw === 'object' && 'ok' in raw) return Boolean((raw as { ok?: unknown }).ok);
      return Boolean(raw);
    },
    async stop(): Promise<unknown> {
      try {
        return await host.request<unknown>('stop', {});
      } finally {
        closeAllPtys();
        settleExited(undefined);
      }
    },
  };

  const dispose = async () => {
    closeAllPtys();
    settleExited(undefined);
    await host.dispose();
  };

  return { kind: 'ready', support, kernel, dispose };
}

export async function resetNativeTheiaDisk(options: {
  bridge: NativeComputeBridge;
  accountId: string;
  diskName: string;
}): Promise<boolean> {
  const status = await options.bridge.status().catch(() => null);
  if (!status?.unkernel.available) return false;
  await options.bridge.unkernelStart();
  let host: HostSession;
  try {
    host = await openHostSession(options.bridge, () => {});
  } catch (error) {
    throw rpcError(toHostRpcError(error));
  }
  try {
    await host.request('reset', { accountId: options.accountId, diskName: options.diskName });
    return true;
  } catch (error) {
    throw rpcError(toHostRpcError(error));
  } finally {
    await host.dispose();
  }
}
