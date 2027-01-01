import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  type NativeComputeBridge,
  type NativeComputeStatus,
  type NativeHostStatus,
} from '../src/lib/native-compute.ts';
import { encodeHostRequest, parseHostLine, toHostRpcError } from '../src/lib/theia/host-protocol.ts';
import { bootNativeTheiaHost, resetNativeTheiaDisk, resolveNativeImageUrl } from '../src/lib/theia/native-host.ts';
import type { TheiaStatus } from '../src/lib/theia/runtime-types.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

// runtime.ts imports terminal.ts, which imports a CSS asset Vite normally
// handles. Stub that CSS import so the real runtime runs under Node tests.
const cssStub = `data:text/javascript,${encodeURIComponent('export default {};')}`;
const theiaLoader = `
const CSS_STUB = ${JSON.stringify(cssStub)};
export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@wterm/dom/css') return { url: CSS_STUB, shortCircuit: true };
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(theiaLoader)}`);

interface HostRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

type HostEmit = (event: string, data?: unknown) => void;
type HostHandler = (request: HostRequest, emit: HostEmit) => unknown | Promise<unknown>;

function unavailableHost(): NativeHostStatus {
  return { available: false, running: false, capabilities: [], version: null, detail: null };
}

function defaultHandle(request: HostRequest): unknown {
  switch (request.method) {
    case 'boot':
      return {
        support: { ok: true, wasm: true, bigint: true, jspi: true, memory64: false, problems: [] },
        cmdline: 'console=hvc0',
      };
    case 'exec':
      return { exitCode: 0, stdout: '', stderr: '', signal: null };
    case 'sync':
      return { ok: true };
    case 'stop':
      return {};
    case 'spawn':
      return { ptyId: 3 };
    case 'pty-write':
    case 'pty-resize':
    case 'pty-close':
    case 'reset':
      return {};
    default:
      return {};
  }
}

function hostHandler(overrides: Partial<Record<string, HostHandler>> = {}): HostHandler {
  return (request, emit) => {
    const override = overrides[request.method];
    if (override) return override(request, emit);
    return defaultHandle(request);
  };
}

function errorPayload(error: unknown) {
  if (error && typeof error === 'object') {
    const record = error as { message?: unknown; code?: unknown; support?: unknown };
    return {
      ...(typeof record.code === 'string' ? { code: record.code } : {}),
      message: typeof record.message === 'string' ? record.message : String(error),
      ...(record.support !== undefined ? { support: record.support } : {}),
    };
  }
  return { message: String(error) };
}

function createFakeHostBridge(options: { available?: boolean; statusError?: Error; handle?: HostHandler } = {}) {
  const requests: HostRequest[] = [];
  let listener: ((line: string) => void) | null = null;
  let unlistenCalls = 0;
  let unkernelStartCalls = 0;
  const emit: HostEmit = (event, data) => {
    listener?.(JSON.stringify(data === undefined ? { event } : { event, data }));
  };
  const status: NativeComputeStatus = {
    crowd: unavailableHost(),
    unkernel:
      options.available === false
        ? unavailableHost()
        : { available: true, running: false, capabilities: [], version: '0.3', detail: null },
  };
  const bridge: NativeComputeBridge = {
    platform: 'tauri',
    async status() {
      if (options.statusError) throw options.statusError;
      return status;
    },
    async crowdStart() {
      throw new Error('unused native bridge method');
    },
    async crowdStop() {
      throw new Error('unused native bridge method');
    },
    async unkernelStart() {
      unkernelStartCalls += 1;
      return status.unkernel;
    },
    async unkernelRequest(line) {
      const request = JSON.parse(line) as HostRequest;
      requests.push(request);
      const run = async () => {
        const handler = listener;
        const respond = (payload: Record<string, unknown>) => {
          handler?.(JSON.stringify({ id: request.id, ...payload }));
        };
        try {
          const result = options.handle ? await options.handle(request, emit) : defaultHandle(request);
          respond({ result: result ?? {} });
        } catch (error) {
          respond({ error: errorPayload(error) });
        }
      };
      await Promise.resolve().then(run);
    },
    async unkernelStop() {
      return status.unkernel;
    },
    async onUnkernelLine(handler) {
      listener = handler;
      return () => {
        unlistenCalls += 1;
        if (listener === handler) listener = null;
      };
    },
  };
  return {
    bridge,
    requests,
    emit,
    get unlistenCalls() {
      return unlistenCalls;
    },
    get unkernelStartCalls() {
      return unkernelStartCalls;
    },
    get listener() {
      return listener;
    },
  };
}

function nativeOptions(bridge: NativeComputeBridge) {
  return {
    bridge,
    accountId: 'u1',
    imageUrl: '',
    wispServers: [],
    memoryMiB: 1024,
    cpus: 1,
    diskName: 'flaxia-theia-u1',
    diskVersion: '1',
    diskBytes: 1024,
  };
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test('host protocol encodes, parses and normalizes messages', () => {
  assert.equal(encodeHostRequest(7, 'exec', { file: 'sh' }), '{"id":7,"method":"exec","params":{"file":"sh"}}');
  assert.equal(encodeHostRequest(1, 'sync'), '{"id":1,"method":"sync","params":{}}');

  assert.deepEqual(parseHostLine('{"id":1,"result":{"ok":true}}'), { id: 1, result: { ok: true } });
  assert.deepEqual(parseHostLine('{"id":2,"error":{"code":"running","message":"busy"}}'), {
    id: 2,
    error: { code: 'running', message: 'busy' },
  });
  assert.deepEqual(parseHostLine('{"event":"progress","data":{"stage":"image"}}'), {
    event: 'progress',
    data: { stage: 'image' },
  });
  assert.deepEqual(parseHostLine('{"event":"exited"}'), { event: 'exited', data: undefined });
  assert.equal(parseHostLine('not json'), null);
  assert.equal(parseHostLine('[]'), null);
  assert.equal(parseHostLine('null'), null);
  assert.equal(parseHostLine('{"event":""}'), null);

  const error = Object.assign(new Error('boom'), { code: 'failed', support: { ok: false } });
  assert.deepEqual(toHostRpcError(error), { message: 'boom', code: 'failed', support: { ok: false } });
  assert.deepEqual(toHostRpcError({ code: 'running', message: 'busy' }), {
    code: 'running',
    message: 'busy',
  });
  assert.deepEqual(toHostRpcError('oops'), { message: 'oops' });
  assert.deepEqual(toHostRpcError(undefined), { message: 'Unknown error' });
});

test('resolveNativeImageUrl resolves app-relative image paths against the API origin', () => {
  assert.equal(resolveNativeImageUrl(''), '');
  assert.equal(resolveNativeImageUrl('   '), '');
  assert.equal(resolveNativeImageUrl('/theia/alpine.erofs'), 'https://flaxia.app/theia/alpine.erofs');
  assert.equal(resolveNativeImageUrl('https://cdn.example/alpine.erofs'), 'https://cdn.example/alpine.erofs');
  assert.equal(
    resolveNativeImageUrl('/theia/alpine.erofs', 'https://api.example/'),
    'https://api.example/theia/alpine.erofs',
  );
  assert.equal(
    resolveNativeImageUrl('theia/alpine.erofs', 'https://api.example/'),
    'https://api.example/theia/alpine.erofs',
  );
});

test('bootNativeTheiaHost returns null when unkernel is unavailable', async () => {
  const fake = createFakeHostBridge({ available: false });
  const outcome = await bootNativeTheiaHost(nativeOptions(fake.bridge));
  assert.equal(outcome, null);
  assert.equal(fake.unkernelStartCalls, 0);
});

test('bootNativeTheiaHost reports unsupported support reports', async () => {
  const support = {
    ok: false,
    wasm: true,
    bigint: true,
    jspi: false,
    memory64: false,
    problems: ['JSPI missing'],
  };
  const fake = createFakeHostBridge({
    handle: hostHandler({
      boot: () => {
        throw Object.assign(new Error('JSPI missing'), { code: 'unsupported', support });
      },
    }),
  });
  const outcome = await bootNativeTheiaHost(nativeOptions(fake.bridge));
  assert.ok(outcome);
  assert.equal(outcome.kind, 'unsupported');
  if (outcome?.kind === 'unsupported') assert.deepEqual(outcome.support, support);
  assert.equal(fake.unlistenCalls, 1);
});

test('bootNativeTheiaHost throws other boot errors', async () => {
  const fake = createFakeHostBridge({
    handle: hostHandler({
      boot: () => {
        throw Object.assign(new Error('kernel exploded'), { code: 'boot-failed' });
      },
    }),
  });
  await assert.rejects(
    bootNativeTheiaHost(nativeOptions(fake.bridge)),
    (error: Error & { code?: string }) => error.message === 'kernel exploded' && error.code === 'boot-failed',
  );
  assert.equal(fake.unlistenCalls, 1);
});

test('bootNativeTheiaHost adapts kernel requests, ptys and disposal', async () => {
  const fake = createFakeHostBridge({
    handle: hostHandler({
      boot: () => ({
        support: { ok: true, wasm: true, bigint: true, jspi: true, memory64: false, problems: [] },
        cmdline: 'console=hvc0',
      }),
      exec: () => ({ exitCode: 42, signal: 9, stdout: 'out', stderr: 'err' }),
      sync: () => ({ ok: true }),
      stop: () => ({}),
    }),
  });
  const outcome = await bootNativeTheiaHost(nativeOptions(fake.bridge));
  assert.ok(outcome);
  assert.equal(outcome.kind, 'ready');
  if (!outcome || outcome.kind !== 'ready') return;

  assert.equal(outcome.kernel.cmdline, 'console=hvc0');
  assert.deepEqual(await outcome.kernel.exec('sh', ['-c', 'echo hi'], { timeout: 5000 }), {
    exitCode: 42,
    signal: 9,
    stdout: 'out',
    stderr: 'err',
  });
  assert.deepEqual(fake.requests.find((request) => request.method === 'exec')?.params, {
    file: 'sh',
    args: ['-c', 'echo hi'],
    timeout: 5000,
  });

  assert.equal(await outcome.kernel.sync({ timeout: 5000 }), true);
  assert.deepEqual(fake.requests.find((request) => request.method === 'sync')?.params, { timeout: 5000 });

  const pty = await outcome.kernel.spawn('sh', ['-i'], { cols: 80, rows: 24, timeout: 5000 });
  assert.deepEqual(fake.requests.find((request) => request.method === 'spawn')?.params, {
    command: 'sh',
    args: ['-i'],
    cols: 80,
    rows: 24,
    timeout: 5000,
  });

  const reader = pty.output.getReader();
  fake.emit('pty-output', { ptyId: 3, data: Buffer.from('hello ').toString('base64') });
  fake.emit('pty-output', { ptyId: 3, data: Buffer.from('world').toString('base64') });
  fake.emit('pty-exit', { ptyId: 3 });
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  assert.equal(new TextDecoder().decode(concatBytes(chunks)), 'hello world');

  await pty.write('abc');
  assert.deepEqual(fake.requests.find((request) => request.method === 'pty-write')?.params, {
    ptyId: 3,
    data: Buffer.from('abc').toString('base64'),
  });

  pty.resize(120, 40);
  await flush();
  assert.deepEqual(fake.requests.find((request) => request.method === 'pty-resize')?.params, {
    ptyId: 3,
    cols: 120,
    rows: 40,
  });

  await pty.close();
  assert.deepEqual(fake.requests.find((request) => request.method === 'pty-close')?.params, { ptyId: 3 });

  await outcome.kernel.stop();
  await outcome.kernel.exited;
  assert.deepEqual(fake.requests.find((request) => request.method === 'stop')?.params, {});

  await outcome.dispose();
  assert.equal(fake.unlistenCalls, 1);
});

test('resetNativeTheiaDisk handles availability, success and RPC errors', async () => {
  const unavailable = createFakeHostBridge({ available: false });
  assert.equal(
    await resetNativeTheiaDisk({ bridge: unavailable.bridge, accountId: 'u1', diskName: 'flaxia-theia-u1' }),
    false,
  );
  assert.equal(unavailable.unkernelStartCalls, 0);

  const success = createFakeHostBridge({
    handle: hostHandler({
      reset: () => ({}),
    }),
  });
  assert.equal(
    await resetNativeTheiaDisk({ bridge: success.bridge, accountId: 'u1', diskName: 'flaxia-theia-u1' }),
    true,
  );
  assert.deepEqual(success.requests.find((request) => request.method === 'reset')?.params, {
    accountId: 'u1',
    diskName: 'flaxia-theia-u1',
  });
  assert.equal(success.unlistenCalls, 1);

  const running = createFakeHostBridge({
    handle: hostHandler({
      reset: () => {
        throw Object.assign(new Error('Stop Flaxia Theia before resetting its data disk.'), { code: 'running' });
      },
    }),
  });
  await assert.rejects(
    resetNativeTheiaDisk({ bridge: running.bridge, accountId: 'u1', diskName: 'flaxia-theia-u1' }),
    (error: Error & { code?: string }) => error.code === 'running' && /before resetting/.test(error.message),
  );
  assert.equal(running.unlistenCalls, 1);
});

test('TheiaRuntime boots and resets through the native host bridge', { timeout: 15000 }, async () => {
  const fake = createFakeHostBridge({
    handle: hostHandler({
      boot: () => ({
        support: { ok: true, wasm: true, bigint: true, jspi: true, memory64: false, problems: [] },
        cmdline: 'console=hvc0',
      }),
      exec: () => ({ exitCode: 0, stdout: '', stderr: '', signal: null }),
      sync: () => ({ ok: true }),
      stop: (_request, emit) => {
        emit('exited', { code: 0 });
        return {};
      },
      reset: () => ({}),
    }),
  });
  const statuses: TheiaStatus[] = [];
  const logs: string[] = [];
  const notices: string[] = [];
  const { TheiaRuntime } = await import('../src/lib/theia/runtime.ts');
  const runtime = new TheiaRuntime({
    accountId: 'u1',
    imageUrl: '',
    wispServers: [],
    nativeCompute: fake.bridge,
    onStatus: (status) => statuses.push(status),
    onLog: (line) => logs.push(line),
    onNotice: (message) => notices.push(message),
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: false, status: 401, json: async () => null })) as unknown as typeof fetch;
  try {
    await runtime.boot();
    assert.equal(runtime.status.phase, 'running');
    assert.ok(runtime.kernel);
    assert.ok(logs.length > 0);
    assert.ok(logs.some((line) => line.includes('Wisp ticket unavailable (HTTP 401)')));
    assert.ok(notices.some((message) => message.includes('Wisp ticket unavailable (HTTP 401)')));

    await runtime.dispose();
    assert.ok(fake.requests.some((request) => request.method === 'sync'));
    assert.ok(fake.requests.some((request) => request.method === 'stop'));

    await runtime.reset();
    assert.equal(runtime.status.phase, 'stopped');
    assert.ok(fake.requests.some((request) => request.method === 'reset'));
    assert.ok(statuses.some((status) => status.phase === 'stopped'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('TheiaRuntime attaches the Wisp ticket before starting the native host', { timeout: 15000 }, async () => {
  const fake = createFakeHostBridge({
    handle: hostHandler({
      boot: () => ({
        support: { ok: true, wasm: true, bigint: true, jspi: true, memory64: false, problems: [] },
        cmdline: 'console=hvc0',
      }),
      exec: () => ({ exitCode: 0, stdout: '', stderr: '', signal: null }),
      sync: () => ({ ok: true }),
      stop: () => ({}),
    }),
  });
  const { TheiaRuntime } = await import('../src/lib/theia/runtime.ts');
  const runtime = new TheiaRuntime({
    accountId: 'u1',
    imageUrl: '',
    wispServers: ['wss://wisp.example/'],
    nativeCompute: fake.bridge,
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ticket: 'tkt-123' }),
  })) as unknown as typeof fetch;
  try {
    await runtime.boot();
    const bootRequest = fake.requests.find((request) => request.method === 'boot');
    assert.ok(bootRequest);
    const servers = bootRequest.params.wispServers;
    assert.ok(Array.isArray(servers));
    assert.equal(servers.length, 1);
    const url = new URL(servers[0]);
    assert.equal(url.origin, 'wss://wisp.example');
    assert.equal(url.searchParams.get('ticket'), 'tkt-123');
    await runtime.dispose();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('TheiaRuntime surfaces a Wisp ticket failure notice and boots with bare servers', { timeout: 15000 }, async () => {
  const fake = createFakeHostBridge({
    handle: hostHandler({
      boot: () => ({
        support: { ok: true, wasm: true, bigint: true, jspi: true, memory64: false, problems: [] },
        cmdline: 'console=hvc0',
      }),
      exec: () => ({ exitCode: 0, stdout: '', stderr: '', signal: null }),
      sync: () => ({ ok: true }),
      stop: () => ({}),
    }),
  });
  const notices: string[] = [];
  const { TheiaRuntime } = await import('../src/lib/theia/runtime.ts');
  const runtime = new TheiaRuntime({
    accountId: 'u1',
    imageUrl: '',
    wispServers: ['wss://wisp.example/'],
    nativeCompute: fake.bridge,
    onNotice: (message) => notices.push(message),
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: 'wisp_unauthorized' }),
  })) as unknown as typeof fetch;
  try {
    await runtime.boot();
    assert.equal(runtime.status.phase, 'running');
    const bootRequest = fake.requests.find((request) => request.method === 'boot');
    assert.ok(bootRequest);
    assert.deepEqual(bootRequest.params.wispServers, ['wss://wisp.example/']);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /Wisp ticket unavailable \(HTTP 401\)/);
    await runtime.dispose();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('TheiaRuntime stops a native kernel that becomes ready after dispose', { timeout: 15000 }, async () => {
  let resolveBoot = () => {};
  const bootResponse = new Promise<unknown>((resolve) => {
    resolveBoot = () => {
      resolve({
        support: { ok: true, wasm: true, bigint: true, jspi: true, memory64: false, problems: [] },
        cmdline: 'console=hvc0',
      });
    };
  });
  const fake = createFakeHostBridge({
    handle: hostHandler({
      boot: () => bootResponse,
      exec: () => ({ exitCode: 0, stdout: '', stderr: '', signal: null }),
      sync: () => ({ ok: true }),
      stop: () => ({}),
    }),
  });
  const statuses: TheiaStatus[] = [];
  const { TheiaRuntime } = await import('../src/lib/theia/runtime.ts');
  const runtime = new TheiaRuntime({
    accountId: 'u1',
    imageUrl: '',
    wispServers: [],
    nativeCompute: fake.bridge,
    onStatus: (status) => statuses.push(status),
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: false, status: 401, json: async () => null })) as unknown as typeof fetch;
  try {
    const booting = runtime.boot();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (fake.requests.some((request) => request.method === 'boot')) break;
      await flush();
    }
    assert.ok(fake.requests.some((request) => request.method === 'boot'));
    await runtime.dispose();
    resolveBoot();
    await booting;

    const bootIndex = fake.requests.findIndex((request) => request.method === 'boot');
    const syncIndex = fake.requests.findIndex((request) => request.method === 'sync');
    const stopIndex = fake.requests.findIndex((request) => request.method === 'stop');
    assert.ok(syncIndex > bootIndex, 'sync must follow the delayed boot');
    assert.ok(stopIndex > syncIndex, 'stop must follow sync');
    assert.equal(runtime.kernel, null);
    assert.ok(!statuses.some((status) => status.phase === 'running'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('unkernel host process speaks the line protocol end to end', { timeout: 90000 }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'flaxia-theia-host-'));
  const child = spawn(process.execPath, ['packages/flaxia-theia/host/unkernel-host.mjs'], {
    cwd: root,
    env: { ...process.env, FLAXIA_NATIVE_DATA_DIR: dataDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stdin = child.stdin;
  const stdout = child.stdout;
  const stderrStream = child.stderr;
  if (!stdin || !stdout || !stderrStream) throw new Error('host process stdio was not piped');

  let stderr = '';
  stderrStream.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  interface HostResponse {
    id?: number;
    result?: unknown;
    error?: { code?: string; message?: string; support?: unknown };
    event?: string;
    data?: unknown;
  }
  interface HostEvent {
    event: string;
    data: unknown;
  }
  interface HostError extends Error {
    code?: string;
    support?: unknown;
  }

  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: HostError) => void }>();
  const events: HostEvent[] = [];
  const eventWaiters: Array<{
    predicate: (event: HostEvent) => boolean;
    resolve: (event: HostEvent) => void;
    reject: (error: Error) => void;
  }> = [];
  let nextId = 0;
  let childExited = false;
  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on('exit', (code, signal) => {
      childExited = true;
      resolve({ code, signal });
    });
  });

  const reader = readline.createInterface({ input: stdout });
  reader.on('line', (line) => {
    let message: HostResponse;
    try {
      message = JSON.parse(line) as HostResponse;
    } catch {
      return;
    }
    if (typeof message.id === 'number') {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.error) {
        const error = new Error(message.error.message ?? 'Host error') as HostError;
        if (message.error.code) error.code = message.error.code;
        if (message.error.support !== undefined) error.support = message.error.support;
        entry.reject(error);
      } else {
        entry.resolve(message.result);
      }
      return;
    }
    if (typeof message.event === 'string') {
      const event: HostEvent = { event: message.event, data: message.data };
      events.push(event);
      for (let index = eventWaiters.length - 1; index >= 0; index -= 1) {
        if (eventWaiters[index].predicate(event)) {
          const waiter = eventWaiters.splice(index, 1)[0];
          waiter.resolve(event);
        }
      }
    }
  });

  child.on('exit', () => {
    for (const entry of pending.values()) {
      entry.reject(Object.assign(new Error('host process exited'), { code: 'host-exit' }));
    }
    pending.clear();
    for (const waiter of eventWaiters.splice(0)) {
      waiter.reject(new Error(`host process exited while waiting for an event (stderr: ${stderr})`));
    }
  });

  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const raceTimeout = <T>(promise: Promise<T>, ms: number): Promise<T | null> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      void promise.then((value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });

  const request = (method: string, params?: unknown, timeoutMs = 20000): Promise<unknown> => {
    const id = ++nextId;
    const line = JSON.stringify({ id, method, params: params ?? {} });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error(`timeout waiting for ${method} (stderr: ${stderr})`), { code: 'timeout' }));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      if (childExited) {
        clearTimeout(timer);
        pending.delete(id);
        reject(Object.assign(new Error('host process already exited'), { code: 'host-exit' }));
        return;
      }
      stdin.write(`${line}\n`);
    });
  };

  const waitForEvent = (predicate: (event: HostEvent) => boolean, timeoutMs = 30000): Promise<HostEvent> => {
    const existing = events.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve: (event: HostEvent) => {
          clearTimeout(timer);
          resolve(event);
        },
        reject: (error: Error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        const index = eventWaiters.indexOf(waiter);
        if (index >= 0) eventWaiters.splice(index, 1);
        reject(new Error(`timeout waiting for event (stderr: ${stderr})`));
      }, timeoutMs);
      eventWaiters.push(waiter);
    });
  };

  try {
    const bootParams = {
      accountId: 'test',
      diskName: 'flaxia-theia-test',
      memoryMiB: 64,
      cpus: 1,
      imageUrl: '',
      wispServers: [],
    };
    const accountDir = join(dataDir, 'accounts', 'test');
    const lockPath = join(accountDir, 'flaxia-theia-test.lock');
    mkdirSync(accountDir, { recursive: true });
    writeFileSync(lockPath, String(process.pid));

    const lockedBoot = await request('boot', bootParams, 10000).then(
      () => null,
      (error: HostError) => error,
    );
    assert.ok(lockedBoot);
    assert.equal(lockedBoot.code, 'locked');
    const lockedDiskFiles = readdirSync(accountDir).filter((name) => name.endsWith('.img'));
    assert.deepEqual(lockedDiskFiles, [], 'a locked workspace must not create its data disk');

    const lockedReset = await request('reset', { accountId: 'test', diskName: 'flaxia-theia-test' }, 10000).then(
      () => null,
      (error: HostError) => error,
    );
    assert.ok(lockedReset);
    assert.equal(lockedReset.code, 'locked');
    rmSync(lockPath, { force: true });

    const bootResult = (await request('boot', bootParams, 30000)) as {
      support?: { ok?: boolean };
      cmdline?: unknown;
    };
    assert.equal(bootResult.support?.ok, true);
    assert.equal(typeof bootResult.cmdline, 'string');
    assert.equal(existsSync(lockPath), true, 'boot must own the workspace lock');

    const secondBoot = await request('boot', bootParams, 10000).then(
      () => null,
      (error: HostError) => error,
    );
    assert.ok(secondBoot);
    assert.ok(
      secondBoot.code === 'already-running' || /already[- ]running/i.test(secondBoot.message),
      `unexpected second boot error: ${secondBoot.message}`,
    );

    let execResult: { exitCode?: unknown; stdout?: unknown } | null = null;
    let lastExecError: unknown = null;
    const execDeadline = Date.now() + 30000;
    while (Date.now() < execDeadline) {
      try {
        const candidate = (await request(
          'exec',
          { file: 'sh', args: ['-c', 'echo native-hi'], timeout: 5000 },
          10000,
        )) as { exitCode?: unknown; stdout?: unknown };
        if (candidate.exitCode === 0 && candidate.stdout === 'native-hi\n') {
          execResult = candidate;
          break;
        }
        lastExecError = new Error(`unexpected exec result: ${JSON.stringify(candidate)}`);
      } catch (error) {
        lastExecError = error;
      }
      await wait(250);
    }
    assert.ok(
      execResult,
      `exec never became ready: ${lastExecError instanceof Error ? lastExecError.message : String(lastExecError)}`,
    );
    assert.equal(execResult.exitCode, 0);
    assert.equal(execResult.stdout, 'native-hi\n');

    const spawnResult = (await request(
      'spawn',
      { command: 'sh', args: ['-c', 'echo pty-ok'], cols: 80, rows: 24, timeout: 5000 },
      20000,
    )) as { ptyId?: unknown };
    const ptyId = spawnResult.ptyId;
    assert.equal(typeof ptyId, 'number');
    const ptyOutput = await waitForEvent((event) => {
      if (event.event !== 'pty-output') return false;
      const data = event.data as { ptyId?: unknown; data?: unknown } | null;
      if (!data || data.ptyId !== ptyId || typeof data.data !== 'string') return false;
      return Buffer.from(data.data, 'base64').toString('utf8').includes('pty-ok');
    }, 30000);
    assert.ok(ptyOutput);
    const ptyExit = await waitForEvent((event) => {
      if (event.event !== 'pty-exit') return false;
      const data = event.data as { ptyId?: unknown } | null;
      return Boolean(data && data.ptyId === ptyId);
    }, 30000);
    assert.ok(ptyExit);

    const resetWhileRunning = await request('reset', { accountId: 'test', diskName: 'flaxia-theia-test' }, 15000).then(
      () => null,
      (error: HostError) => error,
    );
    assert.ok(resetWhileRunning);
    assert.equal(resetWhileRunning.code, 'running');

    const stopResult = await request('stop', {}, 20000);
    assert.deepEqual(stopResult, {});
    const exitedEvent = await waitForEvent((event) => event.event === 'exited', 20000);
    assert.ok(exitedEvent);

    assert.equal(existsSync(lockPath), false);

    const resetResult = await request('reset', { accountId: 'test', diskName: 'flaxia-theia-test' }, 20000);
    assert.deepEqual(resetResult, {});
    const diskFiles = existsSync(accountDir) ? readdirSync(accountDir).filter((name) => name.endsWith('.img')) : [];
    assert.deepEqual(diskFiles, []);

    stdin.end();
    const exit = await raceTimeout(exitPromise, 15000);
    assert.ok(exit, `host did not exit after stdin closed (stderr: ${stderr})`);
    assert.equal(exit.code, 0);
  } finally {
    reader.close();
    if (!childExited) {
      try {
        stdin.end();
      } catch {
        // Already closed.
      }
      await raceTimeout(exitPromise, 2000);
      if (!childExited) {
        child.kill('SIGKILL');
        await raceTimeout(exitPromise, 2000);
      }
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
});
