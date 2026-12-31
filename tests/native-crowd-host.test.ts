import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  createNativeCrowdController,
  createNativeCrowdControllerIfAvailable,
  NATIVE_CROWD_CONSENT_KEY,
  type NativeCrowdStorage,
} from '../src/lib/crowd-native-host.ts';
import {
  type CrowdConsentControls,
  canRunFlaxiaNode,
  grantCrowdConsent,
  initCrowdNode,
  resolveCrowdConsentState,
  stopCrowdNode,
} from '../src/lib/crowd-node.ts';
import {
  type NativeComputeBridge,
  type NativeComputeStatus,
  type NativeCrowdStartOptions,
  setNativeComputeBridgeForTests,
  unavailableHostStatus,
} from '../src/lib/native-compute.ts';

afterEach(() => {
  setNativeComputeBridgeForTests(undefined);
  delete (globalThis as { window?: unknown }).window;
});

interface FakeBridgeOptions {
  crowdAvailable?: boolean;
  capabilities?: unknown;
  statusError?: Error;
}

function createFakeBridge(options: FakeBridgeOptions = {}) {
  const starts: NativeCrowdStartOptions[] = [];
  const stops: number[] = [];
  let running = false;
  const status: NativeComputeStatus = {
    crowd: {
      available: options.crowdAvailable ?? true,
      running: false,
      capabilities: (options.capabilities ?? ['image-process']) as string[],
      version: '0.1',
      detail: null,
    },
    unkernel: unavailableHostStatus(),
  };
  const unused = async () => {
    throw new Error('unused native bridge method');
  };
  const bridge: NativeComputeBridge = {
    platform: 'tauri',
    async status() {
      if (options.statusError) throw options.statusError;
      return status;
    },
    async crowdStart(config) {
      starts.push(config);
      running = true;
      return { running: true, pid: 99 };
    },
    async crowdStop() {
      stops.push(1);
      running = false;
      return { running: false, pid: null };
    },
    unkernelStart: unused,
    unkernelRequest: unused,
    unkernelStop: unused,
    async onUnkernelLine() {
      return () => {};
    },
  };
  return {
    bridge,
    starts,
    stops,
    get running() {
      return running;
    },
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const storage: NativeCrowdStorage = {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
  return { storage, map };
}

function baseOptions(bridge: NativeComputeBridge) {
  return {
    bridge,
    orchestratorUrl: 'https://crowd.example.com',
    siteId: 'flaxia',
    capabilities: ['image-process'],
  };
}

test('createNativeCrowdControllerIfAvailable gates on bridge status and filters capabilities', async () => {
  const base = baseOptions(createFakeBridge().bridge);
  assert.equal(await createNativeCrowdControllerIfAvailable({ ...base, bridge: null }), null);

  const unavailable = createFakeBridge({ crowdAvailable: false });
  assert.equal(await createNativeCrowdControllerIfAvailable({ ...baseOptions(unavailable.bridge) }), null);

  const rejected = createFakeBridge({ statusError: new Error('status failed') });
  assert.equal(await createNativeCrowdControllerIfAvailable({ ...baseOptions(rejected.bridge) }), null);

  const available = createFakeBridge({ capabilities: ['image-process'] });
  const { storage } = memoryStorage();
  const controller = await createNativeCrowdControllerIfAvailable({
    ...baseOptions(available.bridge),
    storage,
  });
  assert.ok(controller);
  assert.equal(controller.getConsentState(), 'unset');
  assert.equal(available.starts.length, 0);

  const messy = createFakeBridge({
    capabilities: ['image-process', '', 42, null, 'vector-embed'],
  });
  const filtered = await createNativeCrowdControllerIfAvailable({
    ...baseOptions(messy.bridge),
    storage: memoryStorage().storage,
  });
  assert.ok(filtered);
  filtered.grant();
  await filtered.whenIdle();
  assert.deepEqual(messy.starts[0]?.capabilities, ['image-process', 'vector-embed']);

  const empty = createFakeBridge({ capabilities: [] });
  const noCapabilities = await createNativeCrowdControllerIfAvailable({
    ...baseOptions(empty.bridge),
    storage: memoryStorage().storage,
  });
  assert.ok(noCapabilities);
  noCapabilities.grant();
  await noCapabilities.whenIdle();
  assert.deepEqual(empty.starts[0]?.capabilities, []);
});

test('native crowd controller handles consent, lifecycle and optional APIs', async () => {
  const fake = createFakeBridge({ capabilities: ['image-process'] });
  const { storage, map } = memoryStorage();
  const consentCalls: string[] = [];
  let controls: CrowdConsentControls | null = null;
  const controller = createNativeCrowdController({
    ...baseOptions(fake.bridge),
    storage,
    onConsentRequired: (next) => {
      consentCalls.push(next.state);
      controls = next;
    },
  });

  assert.equal(controller.getConsentState(), 'unset');
  assert.equal(controller.isRunning(), false);
  assert.deepEqual(consentCalls, ['unset']);
  assert.ok(controls);

  controller.start();
  await controller.whenIdle();
  assert.equal(fake.starts.length, 0);
  assert.equal(controller.isRunning(), false);

  controls.accept();
  await controller.whenIdle();
  assert.equal(controller.getConsentState(), 'granted');
  assert.equal(controller.isRunning(), true);
  assert.equal(map.get(NATIVE_CROWD_CONSENT_KEY), 'granted');
  assert.deepEqual(fake.starts, [
    {
      orchestratorUrl: 'https://crowd.example.com',
      siteId: 'flaxia',
      participate: true,
      capabilities: ['image-process'],
    },
  ]);

  controller.deny();
  await controller.whenIdle();
  assert.equal(controller.getConsentState(), 'denied');
  assert.equal(controller.isRunning(), false);
  assert.equal(map.get(NATIVE_CROWD_CONSENT_KEY), 'denied');
  assert.equal(fake.stops.length, 1);

  controller.start();
  await controller.whenIdle();
  assert.equal(fake.starts.length, 1);

  controller.grant();
  await controller.whenIdle();
  assert.equal(controller.isRunning(), true);
  controller.clearConsent();
  await controller.whenIdle();
  assert.equal(controller.getConsentState(), 'unset');
  assert.equal(controller.isRunning(), false);
  assert.equal(map.has(NATIVE_CROWD_CONSENT_KEY), false);
  assert.equal(fake.stops.length, 2);

  assert.equal(controller.runLocalAiInference, undefined);
  assert.equal(controller.isAiModelPreloaded, undefined);
  assert.equal(controller.preloadAiModel, undefined);
});

test('native crowd controller honors persisted consent and survives storage failures', async () => {
  const grantedBridge = createFakeBridge();
  const grantedStorage = memoryStorage({ [NATIVE_CROWD_CONSENT_KEY]: 'granted' });
  let consentPrompted = false;
  const granted = createNativeCrowdController({
    ...baseOptions(grantedBridge.bridge),
    storage: grantedStorage.storage,
    onConsentRequired: () => {
      consentPrompted = true;
    },
  });
  assert.equal(consentPrompted, false);
  assert.equal(granted.getConsentState(), 'granted');
  assert.equal(granted.isRunning(), false);
  assert.equal(grantedBridge.starts.length, 0);
  granted.start();
  await granted.whenIdle();
  assert.equal(grantedBridge.starts.length, 1);
  assert.equal(granted.isRunning(), true);

  const deniedBridge = createFakeBridge();
  const deniedStorage = memoryStorage({ [NATIVE_CROWD_CONSENT_KEY]: 'denied' });
  consentPrompted = false;
  const denied = createNativeCrowdController({
    ...baseOptions(deniedBridge.bridge),
    storage: deniedStorage.storage,
    onConsentRequired: () => {
      consentPrompted = true;
    },
  });
  assert.equal(consentPrompted, false);
  assert.equal(denied.getConsentState(), 'denied');
  denied.start();
  await denied.whenIdle();
  assert.equal(deniedBridge.starts.length, 0);

  const throwingStorage: NativeCrowdStorage = {
    getItem: () => {
      throw new Error('storage read failed');
    },
    setItem: () => {
      throw new Error('storage write failed');
    },
    removeItem: () => {
      throw new Error('storage remove failed');
    },
  };
  const throwingBridge = createFakeBridge();
  const throwing = createNativeCrowdController({
    ...baseOptions(throwingBridge.bridge),
    storage: throwingStorage,
    onConsentRequired: (controls) => controls.accept(),
  });
  await throwing.whenIdle();
  assert.equal(throwing.getConsentState(), 'granted');
  assert.equal(throwing.isRunning(), true);
  throwing.deny();
  await throwing.whenIdle();
  assert.equal(throwing.getConsentState(), 'denied');
  throwing.clearConsent();
  await throwing.whenIdle();
  assert.equal(throwing.getConsentState(), 'unset');
});

test('canRunFlaxiaNode on Capacitor requires the native compute plugin', () => {
  try {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { origin: 'https://localhost', href: 'https://localhost/', protocol: 'https:' },
        Capacitor: { isNativePlatform: () => true },
      },
    });
    assert.equal(canRunFlaxiaNode(), false);

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { origin: 'https://localhost', href: 'https://localhost/', protocol: 'https:' },
        Capacitor: {
          isNativePlatform: () => true,
          Plugins: { FlaxiaCompute: { crowdStart() {}, status() {} } },
        },
      },
    });
    assert.equal(canRunFlaxiaNode(), true);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

// Keep this last: crowd-node keeps a module-level controller singleton.
test('initCrowdNode prefers the native controller when the bridge is available', async () => {
  const fake = createFakeBridge({ capabilities: ['image-process'] });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {},
      dispatchEvent() {
        return true;
      },
      location: { origin: 'https://flaxia.app', href: 'https://flaxia.app/', protocol: 'https:' },
    },
  });
  setNativeComputeBridgeForTests(fake.bridge);
  try {
    const controller = await initCrowdNode();
    assert.ok(controller);
    assert.equal(fake.starts.length, 0);

    grantCrowdConsent();
    await (controller as { whenIdle?: () => Promise<void> }).whenIdle?.();
    assert.equal(fake.starts.length, 1);

    stopCrowdNode();
    await (controller as { whenIdle?: () => Promise<void> }).whenIdle?.();
    assert.equal(fake.stops.length, 1);

    assert.equal(await resolveCrowdConsentState(), 'granted');
  } finally {
    setNativeComputeBridgeForTests(undefined);
    delete (globalThis as { window?: unknown }).window;
  }
});
