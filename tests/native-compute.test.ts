import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  type CapacitorNativeComputePlugin,
  createCapacitorNativeComputeBridge,
  createTauriNativeComputeBridge,
  getDefaultNativeComputeBridge,
  hasCapacitorNativeComputePlugin,
  setNativeComputeBridgeForTests,
} from '../src/lib/native-compute.ts';

afterEach(() => {
  setNativeComputeBridgeForTests(undefined);
  delete (globalThis as { window?: unknown }).window;
});

function setWindow(value: Record<string, unknown>): void {
  Object.defineProperty(globalThis, 'window', { configurable: true, value });
}

const VALID_STATUS = {
  crowd: {
    available: true,
    running: false,
    capabilities: ['image-process'],
    version: '0.1',
    detail: null,
  },
  unkernel: {
    available: true,
    running: false,
    capabilities: [],
    version: '0.3',
    detail: null,
  },
};

test('Tauri bridge maps commands, arguments and the unkernel event channel', async () => {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push(args === undefined ? { command } : { command, args });
    switch (command) {
      case 'native_compute_status':
        return VALID_STATUS as T;
      case 'crowd_native_start':
        return { running: true, pid: 123 } as T;
      case 'crowd_native_stop':
        return { running: false, pid: null } as T;
      case 'unkernel_native_start':
      case 'unkernel_native_stop':
        return VALID_STATUS.unkernel as T;
      default:
        return undefined as T;
    }
  };
  let listenedEvent = '';
  let eventHandler: ((event: { payload: string }) => void) | null = null;
  let unlistenCalls = 0;
  const listen = async <T>(event: string, handler: (event: { payload: T }) => void): Promise<() => void> => {
    listenedEvent = event;
    eventHandler = handler as (event: { payload: string }) => void;
    return () => {
      unlistenCalls += 1;
    };
  };
  const bridge = createTauriNativeComputeBridge({ invoke, listen });
  assert.equal(bridge.platform, 'tauri');

  const status = await bridge.status();
  assert.deepEqual(status, VALID_STATUS);
  assert.deepEqual(calls.at(-1), { command: 'native_compute_status' });

  const config = {
    orchestratorUrl: 'https://crowd.example.com',
    siteId: 'flaxia',
    participate: true,
    capabilities: ['image-process'],
  };
  assert.deepEqual(await bridge.crowdStart(config), { running: true, pid: 123 });
  assert.deepEqual(calls.at(-1), { command: 'crowd_native_start', args: { config } });

  assert.deepEqual(await bridge.crowdStop(), { running: false, pid: null });
  assert.deepEqual(calls.at(-1), { command: 'crowd_native_stop' });

  assert.deepEqual(await bridge.unkernelStart(), VALID_STATUS.unkernel);
  assert.deepEqual(calls.at(-1), { command: 'unkernel_native_start' });

  const line = '{"id":1,"method":"sync","params":{}}';
  assert.equal(await bridge.unkernelRequest(line), undefined);
  assert.deepEqual(calls.at(-1), { command: 'unkernel_native_request', args: { line } });

  assert.deepEqual(await bridge.unkernelStop(), VALID_STATUS.unkernel);
  assert.deepEqual(calls.at(-1), { command: 'unkernel_native_stop' });

  const received: string[] = [];
  const unlisten = await bridge.onUnkernelLine((value) => received.push(value));
  assert.equal(listenedEvent, 'native-compute://unkernel');
  assert.ok(eventHandler);
  eventHandler({ payload: '{"event":"exited"}' });
  eventHandler({ payload: undefined as unknown as string });
  assert.deepEqual(received, ['{"event":"exited"}', '']);
  await unlisten();
  assert.equal(unlistenCalls, 1);
});

test('Tauri status normalization rejects malformed fields defensively', async () => {
  const invoke = async <T>(): Promise<T> =>
    ({
      crowd: { available: 'yes', running: 1, capabilities: ['image-process', 42, null], version: 7 },
      unkernel: null,
    }) as T;
  const listen =
    async <_T>(): Promise<() => void> =>
    () => {};
  const bridge = createTauriNativeComputeBridge({ invoke, listen });
  assert.deepEqual(await bridge.status(), {
    crowd: {
      available: false,
      running: false,
      capabilities: ['image-process'],
      version: null,
      detail: null,
    },
    unkernel: {
      available: false,
      running: false,
      capabilities: [],
      version: null,
      detail: null,
    },
  });
  const nullBridge = createTauriNativeComputeBridge({
    invoke: async <T>(): Promise<T> => null as T,
    listen,
  });
  assert.deepEqual(await nullBridge.status(), {
    crowd: { available: false, running: false, capabilities: [], version: null, detail: null },
    unkernel: { available: false, running: false, capabilities: [], version: null, detail: null },
  });
});

test('Capacitor bridge maps plugin methods and listener cleanup', async () => {
  const calls: Array<{ method: string; arg?: unknown }> = [];
  let listenerName = '';
  let listenerHandler: ((data: unknown) => void) | null = null;
  let removeCalls = 0;
  const plugin: CapacitorNativeComputePlugin = {
    async status() {
      calls.push({ method: 'status' });
      return VALID_STATUS;
    },
    async crowdStart(options) {
      calls.push({ method: 'crowdStart', arg: options });
      return { running: true, pid: 77 };
    },
    async crowdStop() {
      calls.push({ method: 'crowdStop' });
      return { running: false, pid: null };
    },
    async unkernelStart() {
      calls.push({ method: 'unkernelStart' });
      return VALID_STATUS.unkernel;
    },
    async unkernelRequest(options) {
      calls.push({ method: 'unkernelRequest', arg: options });
    },
    async unkernelStop() {
      calls.push({ method: 'unkernelStop' });
      return VALID_STATUS.unkernel;
    },
    async addListener(eventName, handler) {
      listenerName = eventName;
      listenerHandler = handler;
      return {
        async remove() {
          removeCalls += 1;
        },
      };
    },
  };
  const bridge = createCapacitorNativeComputeBridge(plugin);
  assert.equal(bridge.platform, 'capacitor');
  assert.deepEqual(await bridge.status(), VALID_STATUS);

  const config = {
    orchestratorUrl: 'https://crowd.example.com',
    siteId: 'flaxia',
    participate: true,
    capabilities: ['image-process'],
  };
  assert.deepEqual(await bridge.crowdStart(config), { running: true, pid: 77 });
  assert.deepEqual(await bridge.crowdStop(), { running: false, pid: null });
  assert.deepEqual(await bridge.unkernelStart(), VALID_STATUS.unkernel);
  const line = '{"id":1,"method":"sync","params":{}}';
  await bridge.unkernelRequest(line);
  assert.deepEqual(await bridge.unkernelStop(), VALID_STATUS.unkernel);
  assert.deepEqual(calls, [
    { method: 'status' },
    { method: 'crowdStart', arg: config },
    { method: 'crowdStop' },
    { method: 'unkernelStart' },
    { method: 'unkernelRequest', arg: { line } },
    { method: 'unkernelStop' },
  ]);

  const received: string[] = [];
  const unlisten = await bridge.onUnkernelLine((value) => received.push(value));
  assert.equal(listenerName, 'unkernel');
  assert.ok(listenerHandler);
  listenerHandler('plain');
  listenerHandler({ line: 'wrapped' });
  listenerHandler({ other: true });
  assert.deepEqual(received, ['plain', 'wrapped', '']);
  await unlisten();
  assert.equal(removeCalls, 1);
});

test('default bridge resolution requires the native platform and Capacitor plugin', () => {
  delete (globalThis as { window?: unknown }).window;
  assert.equal(hasCapacitorNativeComputePlugin(), false);
  assert.equal(getDefaultNativeComputeBridge(), null);

  setWindow({ __TAURI_INTERNALS__: {}, location: { href: 'tauri://localhost/', origin: 'tauri://localhost' } });
  assert.equal(hasCapacitorNativeComputePlugin(), false);
  const tauri = getDefaultNativeComputeBridge();
  assert.ok(tauri);
  assert.equal(tauri.platform, 'tauri');
  assert.equal(typeof tauri.status, 'function');

  setWindow({
    location: { href: 'https://localhost/', origin: 'https://localhost' },
    Capacitor: { isNativePlatform: () => true },
  });
  assert.equal(hasCapacitorNativeComputePlugin(), false);
  assert.equal(getDefaultNativeComputeBridge(), null);

  setWindow({
    location: { href: 'https://localhost/', origin: 'https://localhost' },
    Capacitor: {
      isNativePlatform: () => true,
      Plugins: { FlaxiaCompute: { crowdStart() {}, status() {} } },
    },
  });
  assert.equal(hasCapacitorNativeComputePlugin(), true);
  const capacitor = getDefaultNativeComputeBridge();
  assert.ok(capacitor);
  assert.equal(capacitor.platform, 'capacitor');
});

test('test override seam returns the override and restores the default', () => {
  const fake = createTauriNativeComputeBridge({
    invoke: async <T>(): Promise<T> => VALID_STATUS as T,
    listen:
      async <_T>(): Promise<() => void> =>
      () => {},
  });
  setNativeComputeBridgeForTests(fake);
  assert.equal(getDefaultNativeComputeBridge(), fake);

  setNativeComputeBridgeForTests(null);
  assert.equal(getDefaultNativeComputeBridge(), null);

  setWindow({ __TAURI_INTERNALS__: {}, location: { href: 'tauri://localhost/', origin: 'tauri://localhost' } });
  setNativeComputeBridgeForTests(undefined);
  const restored = getDefaultNativeComputeBridge();
  assert.ok(restored);
  assert.notEqual(restored, fake);
  assert.equal(restored.platform, 'tauri');
  setNativeComputeBridgeForTests(undefined);
});
