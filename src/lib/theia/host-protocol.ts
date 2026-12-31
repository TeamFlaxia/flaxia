// Native Theia host line protocol: one JSON object per line between the page
// and the Node host process (packages/flaxia-theia/host/unkernel-host.mjs).
//
//   request   {"id":1,"method":"boot","params":{...}}
//   response  {"id":1,"result":{...}} or {"id":1,"error":{"code","message","support"?}}
//   event     {"event":"progress","data":...} (no id)

export interface HostRpcError {
  code?: string;
  message: string;
  support?: unknown;
}

export type HostIncoming = { id: number; result?: unknown; error?: HostRpcError } | { event: string; data?: unknown };

export function encodeHostRequest(id: number, method: string, params?: unknown): string {
  return JSON.stringify({ id, method, params: params ?? {} });
}

export function parseHostLine(line: string): HostIncoming | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id === 'number' && Number.isFinite(record.id)) {
    if ('error' in record && record.error !== undefined) {
      return { id: record.id, error: toHostRpcError(record.error) };
    }
    return { id: record.id, result: record.result };
  }
  if (typeof record.event === 'string' && record.event.length > 0) {
    return { event: record.event, data: record.data };
  }
  return null;
}

export function toHostRpcError(error: unknown): HostRpcError {
  if (error instanceof Error) {
    const candidate = error as Error & { code?: unknown; support?: unknown };
    return {
      message: candidate.message || error.name || 'Unknown error',
      ...(typeof candidate.code === 'string' ? { code: candidate.code } : {}),
      ...(candidate.support !== undefined ? { support: candidate.support } : {}),
    };
  }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    const message = typeof record.message === 'string' ? record.message : 'Unknown error';
    return {
      message,
      ...(typeof record.code === 'string' ? { code: record.code } : {}),
      ...(record.support !== undefined ? { support: record.support } : {}),
    };
  }
  return { message: error === undefined ? 'Unknown error' : String(error) };
}
