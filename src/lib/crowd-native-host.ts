import type { CrowdConsentControls, CrowdConsentState, CrowdNodeController } from './crowd-node.ts';
import type { NativeComputeBridge } from './native-compute.ts';

export const NATIVE_CROWD_CONSENT_KEY = 'flaxia.crowd.native.consent.v1';

export interface NativeCrowdStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface NativeCrowdControllerOptions {
  bridge: NativeComputeBridge;
  orchestratorUrl: string;
  siteId: string;
  capabilities: string[];
  storage?: NativeCrowdStorage | null;
  onConsentRequired?: (controls: CrowdConsentControls) => void;
}

export interface NativeCrowdController extends CrowdNodeController {
  /** Resolves once all queued native host calls settle (used by settings/tests). */
  whenIdle(): Promise<void>;
}

function defaultStorage(): NativeCrowdStorage | null {
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

function readConsent(storage: NativeCrowdStorage | null): CrowdConsentState {
  if (!storage) return 'unset';
  try {
    const value = storage.getItem(NATIVE_CROWD_CONSENT_KEY);
    if (value === 'granted' || value === 'denied') return value;
  } catch {
    // Private mode / quota errors must never break participation setup.
  }
  return 'unset';
}

function writeConsent(storage: NativeCrowdStorage | null, value: CrowdConsentState): void {
  if (!storage) return;
  try {
    storage.setItem(NATIVE_CROWD_CONSENT_KEY, value);
  } catch {
    // Ignore storage failures; the in-memory decision still governs this session.
  }
}

function clearStoredConsent(storage: NativeCrowdStorage | null): void {
  if (!storage) return;
  try {
    storage.removeItem(NATIVE_CROWD_CONSENT_KEY);
  } catch {
    // Ignore storage failures.
  }
}

export function createNativeCrowdController(options: NativeCrowdControllerOptions): NativeCrowdController {
  const { bridge, orchestratorUrl, siteId, capabilities, onConsentRequired } = options;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;

  let running = false;
  let consent: CrowdConsentState = readConsent(storage);
  let queue: Promise<void> = Promise.resolve();

  function enqueue(task: () => Promise<void>): void {
    queue = queue.then(task).catch((error) => {
      console.error('Native Crowd node error:', error);
    });
  }

  function enqueueStart(): void {
    enqueue(async () => {
      if (consent !== 'granted' || running) return;
      const state = await bridge.crowdStart({ orchestratorUrl, siteId, participate: true, capabilities });
      running = Boolean(state.running);
    });
  }

  function enqueueStop(): void {
    enqueue(async () => {
      if (!running) return;
      const state = await bridge.crowdStop();
      running = Boolean(state.running);
    });
  }

  function start(): void {
    if (consent !== 'granted') return;
    enqueueStart();
  }

  function stop(): void {
    enqueueStop();
  }

  function grant(): void {
    consent = 'granted';
    writeConsent(storage, consent);
    enqueueStart();
  }

  function deny(): void {
    consent = 'denied';
    writeConsent(storage, consent);
    enqueueStop();
  }

  function clearConsent(): void {
    consent = 'unset';
    clearStoredConsent(storage);
    enqueueStop();
  }

  if (onConsentRequired && consent === 'unset') {
    onConsentRequired({ state: consent, accept: grant, reject: deny });
  }

  return {
    start,
    stop,
    isRunning: () => running,
    getConsentState: () => consent,
    grant,
    deny,
    clearConsent,
    whenIdle: () =>
      queue.then(
        () => undefined,
        () => undefined,
      ),
  };
}

export async function createNativeCrowdControllerIfAvailable(options: {
  bridge: NativeComputeBridge | null;
  orchestratorUrl: string;
  siteId: string;
  onConsentRequired?: (controls: CrowdConsentControls) => void;
  storage?: NativeCrowdStorage | null;
}): Promise<NativeCrowdController | null> {
  const { bridge } = options;
  if (!bridge) return null;
  const status = await bridge.status().catch(() => null);
  if (!status?.crowd.available) return null;
  const capabilities = status.crowd.capabilities.filter((c) => typeof c === 'string' && c.length > 0);
  return createNativeCrowdController({
    bridge,
    orchestratorUrl: options.orchestratorUrl,
    siteId: options.siteId,
    capabilities,
    storage: options.storage,
    onConsentRequired: options.onConsentRequired,
  });
}
