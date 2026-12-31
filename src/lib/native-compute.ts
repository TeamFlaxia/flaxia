import { isCapacitorNativePlatform, isTauriNativePlatform } from './native-api.ts';

export type NativeComputePlatform = 'tauri' | 'capacitor';

export interface NativeHostStatus {
  available: boolean;
  running: boolean;
  capabilities: string[];
  version: string | null;
  detail: string | null;
}

export interface NativeComputeStatus {
  crowd: NativeHostStatus;
  unkernel: NativeHostStatus;
}

export interface NativeCrowdStartOptions {
  orchestratorUrl: string;
  siteId: string;
  participate: boolean;
  capabilities: string[];
}

export interface NativeCrowdState {
  running: boolean;
  pid?: number | null;
}

export interface NativeComputeBridge {
  readonly platform: NativeComputePlatform;
  status(): Promise<NativeComputeStatus>;
  crowdStart(options: NativeCrowdStartOptions): Promise<NativeCrowdState>;
  crowdStop(): Promise<NativeCrowdState>;
  unkernelStart(): Promise<NativeHostStatus>;
  unkernelRequest(line: string): Promise<void>;
  unkernelStop(): Promise<NativeHostStatus>;
  onUnkernelLine(handler: (line: string) => void): Promise<() => void>;
}

export type TauriInvoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
export type TauriListen = <T>(event: string, handler: (event: { payload: T }) => void) => Promise<() => void>;

export interface NativeComputeDeps {
  invoke?: TauriInvoke;
  listen?: TauriListen;
}

export interface CapacitorNativeComputePlugin {
  status(): Promise<unknown>;
  crowdStart(options: NativeCrowdStartOptions): Promise<unknown>;
  crowdStop(): Promise<unknown>;
  unkernelStart(): Promise<unknown>;
  unkernelRequest(options: { line: string }): Promise<unknown>;
  unkernelStop(): Promise<unknown>;
  addListener(eventName: string, handler: (data: unknown) => void): Promise<{ remove(): Promise<void> } | void>;
}

export function unavailableHostStatus(): NativeHostStatus {
  return { available: false, running: false, capabilities: [], version: null, detail: null };
}

function normalizeHostStatus(value: unknown): NativeHostStatus {
  if (!value || typeof value !== 'object') return unavailableHostStatus();
  const record = value as Record<string, unknown>;
  const capabilities = Array.isArray(record.capabilities)
    ? record.capabilities.filter((entry): entry is string => typeof entry === 'string')
    : [];
  return {
    available: record.available === true,
    running: record.running === true,
    capabilities,
    version: typeof record.version === 'string' ? record.version : null,
    detail: typeof record.detail === 'string' ? record.detail : null,
  };
}

export function normalizeStatus(value: unknown): NativeComputeStatus {
  if (!value || typeof value !== 'object') {
    return { crowd: unavailableHostStatus(), unkernel: unavailableHostStatus() };
  }
  const record = value as Record<string, unknown>;
  return {
    crowd: normalizeHostStatus(record.crowd),
    unkernel: normalizeHostStatus(record.unkernel),
  };
}

export function normalizeCrowdState(value: unknown): NativeCrowdState {
  if (!value || typeof value !== 'object') return { running: false, pid: null };
  const record = value as Record<string, unknown>;
  const pid = typeof record.pid === 'number' && Number.isFinite(record.pid) ? record.pid : null;
  return { running: record.running === true, pid };
}

function loadTauriInvoke(): TauriInvoke {
  let cached: TauriInvoke | null = null;
  return async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    if (!cached) {
      const core = await import('@tauri-apps/api/core');
      cached = async function coreInvoke<U>(cmd: string, cmdArgs?: Record<string, unknown>): Promise<U> {
        return core.invoke<U>(cmd, cmdArgs);
      };
    }
    return cached<T>(command, args);
  };
}

function loadTauriListen(): TauriListen {
  let cached: TauriListen | null = null;
  return async function listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<() => void> {
    if (!cached) {
      const api = await import('@tauri-apps/api/event');
      cached = async function coreListen<U>(
        eventName: string,
        eventHandler: (event: { payload: U }) => void,
      ): Promise<() => void> {
        return api.listen<U>(eventName, eventHandler);
      };
    }
    return cached<T>(event, handler);
  };
}

export function createTauriNativeComputeBridge(deps: NativeComputeDeps = {}): NativeComputeBridge {
  const invoke = deps.invoke ?? loadTauriInvoke();
  const listen = deps.listen ?? loadTauriListen();
  return {
    platform: 'tauri',
    async status() {
      return normalizeStatus(await invoke<unknown>('native_compute_status'));
    },
    async crowdStart(options) {
      return normalizeCrowdState(await invoke<unknown>('crowd_native_start', { config: options }));
    },
    async crowdStop() {
      return normalizeCrowdState(await invoke<unknown>('crowd_native_stop'));
    },
    async unkernelStart() {
      return normalizeHostStatus(await invoke<unknown>('unkernel_native_start'));
    },
    async unkernelRequest(line) {
      await invoke<unknown>('unkernel_native_request', { line });
    },
    async unkernelStop() {
      return normalizeHostStatus(await invoke<unknown>('unkernel_native_stop'));
    },
    async onUnkernelLine(handler) {
      return listen<string>('native-compute://unkernel', (event) => {
        handler(String(event.payload ?? ''));
      });
    },
  };
}

function unkernelLineFromEvent(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data && typeof data === 'object') {
    const line = (data as Record<string, unknown>).line;
    if (typeof line === 'string') return line;
  }
  return '';
}

export function createCapacitorNativeComputeBridge(plugin: CapacitorNativeComputePlugin): NativeComputeBridge {
  return {
    platform: 'capacitor',
    async status() {
      return normalizeStatus(await plugin.status());
    },
    async crowdStart(options) {
      return normalizeCrowdState(await plugin.crowdStart(options));
    },
    async crowdStop() {
      return normalizeCrowdState(await plugin.crowdStop());
    },
    async unkernelStart() {
      return normalizeHostStatus(await plugin.unkernelStart());
    },
    async unkernelRequest(line) {
      await plugin.unkernelRequest({ line });
    },
    async unkernelStop() {
      return normalizeHostStatus(await plugin.unkernelStop());
    },
    async onUnkernelLine(handler) {
      const pending = plugin.addListener('unkernel', (data) => {
        handler(unkernelLineFromEvent(data));
      });
      return async () => {
        const subscription = await pending;
        if (subscription && typeof subscription.remove === 'function') {
          await subscription.remove();
        }
      };
    },
  };
}

export function capacitorNativeComputePlugin(): CapacitorNativeComputePlugin | null {
  if (typeof window === 'undefined') return null;
  const capacitor = (window as unknown as { Capacitor?: { Plugins?: Record<string, unknown> } }).Capacitor;
  const plugin = capacitor?.Plugins?.FlaxiaCompute;
  if (!plugin || typeof plugin !== 'object') return null;
  const candidate = plugin as Partial<CapacitorNativeComputePlugin>;
  if (typeof candidate.crowdStart !== 'function' || typeof candidate.status !== 'function') return null;
  return plugin as unknown as CapacitorNativeComputePlugin;
}

export function hasCapacitorNativeComputePlugin(): boolean {
  return isCapacitorNativePlatform() && capacitorNativeComputePlugin() !== null;
}

let bridgeOverride: NativeComputeBridge | null | undefined;

export function getDefaultNativeComputeBridge(): NativeComputeBridge | null {
  if (bridgeOverride !== undefined) return bridgeOverride;
  if (isTauriNativePlatform()) return createTauriNativeComputeBridge();
  if (isCapacitorNativePlatform()) {
    const plugin = capacitorNativeComputePlugin();
    if (plugin) return createCapacitorNativeComputeBridge(plugin);
  }
  return null;
}

/** Test seam: pass `undefined` to restore the default platform resolution. */
export function setNativeComputeBridgeForTests(bridge: NativeComputeBridge | null | undefined): void {
  bridgeOverride = bridge;
}
