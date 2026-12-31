// Flaxia Theia workspace runtime.
//
// unkernel supplies the wasm Linux kernel and the aarch64 user space; this
// module owns the Flaxia pieces: the account-scoped Alpine data disk, the Wisp
// network, the cross-tab disk lock, the terminal and display entry points.
// Input lives in wterm and the display surface; the SDK import is dynamic so
// it is loaded only by /theia.
//
// /theia is a chat/agent workspace now: it boots headless (no guest framebuffer,
// virtio-gpu, WebGL or Vulkan) so the page does not create WebGL contexts or
// fight the browser's other GPU/WASM workloads. Guest commands still run over
// vsock/kwshm through the kernel worker.

import type { BootProgress, DataDiskSpec, DisplayFrame, DisplayMode, Evdev, SupportReport } from 'unkernel/web';
import { API_ORIGIN, isNativeApp } from '../native-api.ts';
import type { NativeComputeBridge } from '../native-compute.ts';
import { getDefaultNativeComputeBridge } from '../native-compute.ts';
import {
  THEIA_DISK_BYTES,
  THEIA_DISK_VERSION,
  THEIA_MEMORY_MIB,
  THEIA_NET_ROUTES,
  theiaCpus,
  theiaDiskName,
  theiaWispServerWithTicket,
  theiaWispTicketEndpoint,
} from './config.ts';
import { isDataDiskResetError } from './disk-errors.ts';
import { DiskLock } from './disk-lock.ts';
import type { TheiaKernel } from './kernel-types.ts';
import {
  bootNativeTheiaHost,
  isNativeTheiaRunningError,
  type NativeTheiaBootOutcome,
  resetNativeTheiaDisk,
} from './native-host.ts';
import type { TheiaPhase, TheiaRuntimeOptions, TheiaStatus } from './runtime-types.ts';
import { openTerminal, type TheiaTerminal } from './terminal.ts';

type UnkernelModule = typeof import('unkernel/web');

export type { TheiaPhase, TheiaRuntimeOptions, TheiaStatus } from './runtime-types.ts';

export class TheiaRuntime {
  readonly #accountId: string;
  readonly #imageUrl: string;
  readonly #wispServers: string[];
  readonly #onStatus: (status: TheiaStatus) => void;
  readonly #onLog: (line: string) => void;
  readonly #onNotice: (message: string) => void;
  readonly #onDisplayChange: (mode: DisplayMode | null) => void;
  readonly #nativeComputeOverride: NativeComputeBridge | null | undefined;
  #nativeDispose: (() => Promise<void>) | null = null;
  #mod: UnkernelModule | null = null;
  #vm: TheiaKernel | null = null;
  #support: SupportReport | null = null;
  #terminal: TheiaTerminal | null = null;
  #displayMode: DisplayMode | null = null;
  #diskLock = new DiskLock();
  #booting = false;
  #disposed = false;
  #status: TheiaStatus = { phase: 'idle', message: '' };

  constructor(options: TheiaRuntimeOptions) {
    this.#accountId = options.accountId;
    this.#imageUrl = options.imageUrl;
    this.#wispServers = options.wispServers;
    this.#onStatus = options.onStatus ?? (() => {});
    this.#onLog = options.onLog ?? (() => {});
    this.#onNotice = options.onNotice ?? (() => {});
    this.#onDisplayChange = options.onDisplayChange ?? (() => {});
    this.#nativeComputeOverride = options.nativeCompute;
  }

  get status(): TheiaStatus {
    return this.#status;
  }

  #resolveNativeBridge(): NativeComputeBridge | null {
    return this.#nativeComputeOverride !== undefined ? this.#nativeComputeOverride : getDefaultNativeComputeBridge();
  }

  /** Ask the Wisp domain for a Wisp ticket and attach it to the server URLs. */
  async #resolveWispServers(): Promise<string[]> {
    const configured = [...this.#wispServers];
    const primary = theiaWispTicketEndpoint(configured[0]);
    const fallback = isNativeApp() ? `${API_ORIGIN}/api/theia/wisp-ticket` : '/api/theia/wisp-ticket';
    const endpoints = primary === fallback ? [primary] : [primary, fallback];
    let ticket = '';
    let advertised = '';
    let lastStatus: number | null = null;
    for (const endpoint of endpoints) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          credentials: 'include',
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) {
          lastStatus = response.status;
          continue;
        }
        const data = (await response.json().catch(() => null)) as { ticket?: unknown; wispUrl?: unknown } | null;
        const candidate = data && typeof data.ticket === 'string' ? data.ticket.trim() : '';
        if (!candidate) continue;
        ticket = candidate;
        if (data && typeof data.wispUrl === 'string') advertised = data.wispUrl.trim();
        break;
      } catch {
        // Network failure: try the next endpoint.
      }
    }
    if (!ticket) {
      this.log(
        lastStatus !== null
          ? `Wisp ticket unavailable (HTTP ${lastStatus}); guest networking may be offline.`
          : 'Wisp ticket unavailable; guest networking may be offline.',
      );
    }
    const servers = advertised && !configured.includes(advertised) ? [advertised, ...configured] : configured;
    if (!ticket) return servers;
    return servers.map((server) => theiaWispServerWithTicket(server, ticket));
  }

  /** The running kernel, for guest commands. Null while it boots or after it stops. */
  get kernel(): TheiaKernel | null {
    return this.#vm;
  }

  /** What checkSupport() said about this browser, once boot() has asked. */
  get support(): SupportReport | null {
    return this.#support;
  }

  /** The guest framebuffer's mode while a program has the display open, else null. */
  get displayMode(): DisplayMode | null {
    return this.#displayMode;
  }

  /** The guest's keyboard, mouse and tablet (needs a display). */
  get evdev(): Evdev | undefined {
    return this.#vm?.evdev;
  }

  /** The latest display frame as RGBA, or null with no display or no frame yet. */
  frame(out?: Uint8ClampedArray): DisplayFrame | null {
    return this.#vm?.frame?.(out) ?? null;
  }

  /** Ask the worker for a fresh frame (a round trip), or null with no display. */
  readFrame(out?: Uint8ClampedArray): Promise<DisplayFrame | null> {
    return this.#vm?.readFrame?.(out) ?? Promise.resolve(null);
  }

  /** Counts frames the worker received with new pixels; undefined when it cannot tell. */
  get frameSeq(): number | undefined {
    const vm = this.#vm;
    const mod = this.#mod;
    return vm && mod && vm instanceof mod.WorkerKernel ? vm.frameSeq : undefined;
  }

  /** Ask the worker for a newer frame without converting the current one. */
  requestFrame(): void {
    const vm = this.#vm;
    const mod = this.#mod;
    if (vm && mod && vm instanceof mod.WorkerKernel) vm.requestFrame();
  }

  async boot(): Promise<void> {
    if (this.#vm || this.#booting) return;
    this.#booting = true;
    this.#disposed = false;
    this.setStatus('checking', 'Checking kernel support…');
    try {
      const bridge = this.#resolveNativeBridge();
      if (bridge) {
        this.setStatus('booting', 'Starting the native kernel host…');
        const wispServers = await this.#resolveWispServers();
        const outcome = await bootNativeTheiaHost({
          bridge,
          accountId: this.#accountId,
          imageUrl: this.#imageUrl,
          wispServers,
          memoryMiB: THEIA_MEMORY_MIB,
          cpus: theiaCpus(),
          diskName: theiaDiskName(this.#accountId),
          diskVersion: THEIA_DISK_VERSION,
          diskBytes: THEIA_DISK_BYTES,
          onProgress: (progress) => this.onProgress(progress as BootProgress),
          onLog: (line) => this.log(line),
        });
        if (outcome) {
          await this.#adoptNativeBoot(outcome);
          return;
        }
        this.setStatus('checking', 'Checking browser support…');
      }
      const mod = await import('unkernel/web');
      this.#mod = mod;
      const support = await mod.checkSupport();
      this.#support = support;
      if (!support.ok) {
        this.setStatus('unsupported', support.problems.join('; '));
        return;
      }
      await this.acquireDiskLock();
      if (this.#disposed) {
        this.releaseDiskLock();
        return;
      }
      this.setStatus('booting', 'Booting Flaxia Theia…');
      // Wisp v1 authenticates the WebSocket upgrade with ?ticket=… (browsers
      // cannot send headers on a WebSocket); without it the guest maps DNS
      // names locally but every TCP stream fails to connect.
      const wispServers = await this.#resolveWispServers();
      const name = theiaDiskName(this.#accountId);
      const disk = (): DataDiskSpec => ({
        kind: 'data',
        template: 'bundled',
        name,
        version: THEIA_DISK_VERSION,
        backend: 'idb',
        size: THEIA_DISK_BYTES,
      });
      const kernelOptions = {
        distro: this.#imageUrl,
        worker: true as const,
        memoryMiB: THEIA_MEMORY_MIB,
        cpus: theiaCpus(),
        // Guest process buffers stay in guest memory (kwshm); the Wisp proxy
        // carries the guest's TCP.
        shm: true,
        // Headless workspace: no guest display, virtio-gpu, GL or Vulkan.
        net: {
          kind: 'net' as const,
          backend: { kind: 'wisp' as const, servers: wispServers, routes: { ...THEIA_NET_ROUTES } },
        },
        onProgress: (progress: BootProgress) => this.onProgress(progress),
        log: (line: string) => this.log(line),
      };
      let vm: TheiaKernel;
      let notice: string | undefined;
      try {
        vm = await mod.createKernel({ ...kernelOptions, disks: [disk()] });
      } catch (firstError) {
        if (this.#disposed) {
          this.releaseDiskLock();
          return;
        }
        const reason = errorMessage(firstError);
        if (!isDataDiskResetError(firstError)) {
          // Never clear the account's data disk for an unrelated failure
          // (a missing image, worker error, etc.). Surface the error; the
          // user can reset the disk through the confirmed Reset disk action.
          throw firstError;
        }
        this.log(`Theia data disk failed (${reason}); clearing it and retrying from the bundled template.`);
        await mod.resetDataDisk({ name, version: THEIA_DISK_VERSION, backend: 'idb' }).catch(() => {});
        vm = await mod.createKernel({ ...kernelOptions, disks: [disk()] });
        notice = `The Theia data disk was reset (${reason}); the workspace started from the bundled template.`;
      }
      this.#vm = vm;
      if (this.#disposed) {
        // dispose() ran while the kernel was starting and left the lock to
        // this boot: flush the disk and stop the worker before the lock can
        // reach another tab.
        this.#vm = null;
        await this.stopKernel(vm);
        this.releaseDiskLock();
        return;
      }
      if (notice) {
        this.log(notice);
        this.#onNotice(notice);
      }
      this.log('Kernel started; waiting for Flaxia Theia user space.');
      await this.waitForGuest(vm);
      if (this.#disposed) return;
      this.setStatus('running', notice ? `Flaxia Theia is ready. ${notice}` : 'Flaxia Theia is ready.');
    } catch (error) {
      if (this.#disposed) return;
      const message = errorMessage(error);
      this.log(message);
      await this.dispose();
      this.setStatus('error', message);
    } finally {
      this.#booting = false;
      if (!this.#vm) {
        // The boot ended without a running VM (unsupported, failed, or a
        // dispose() during boot): give the lock back. Where dispose() has
        // already released it (after the kernel stopped), this is a no-op.
        this.releaseDiskLock();
      }
    }
  }

  async #adoptNativeBoot(outcome: NativeTheiaBootOutcome): Promise<void> {
    this.#support = outcome.support;
    if (outcome.kind === 'unsupported') {
      this.setStatus('unsupported', outcome.support.problems.join('; ') || 'Native kernel support is unavailable.');
      return;
    }
    this.#nativeDispose = outcome.dispose;
    this.#vm = outcome.kernel;
    if (this.#disposed) {
      this.#vm = null;
      await this.stopKernel(outcome.kernel);
      const dispose = this.#nativeDispose;
      this.#nativeDispose = null;
      await dispose?.();
      return;
    }
    this.log('Native kernel host started; waiting for Flaxia Theia user space.');
    await this.waitForGuest(outcome.kernel);
    if (this.#disposed) return;
    this.setStatus('running', 'Flaxia Theia is ready.');
  }

  /** A terminal on a fresh guest login shell, shown in `host`. */
  async openTerminal(host: HTMLElement, command?: string): Promise<void> {
    if (!this.#vm) throw new Error('Flaxia Theia is not running');
    await this.#terminal?.close();
    this.#terminal = await openTerminal(this.#vm, host, command);
    this.#terminal.focus();
  }

  async shutdown(): Promise<void> {
    const vm = this.#vm;
    if (!vm) return;
    this.setStatus('stopping', 'Powering off…');
    try {
      await vm.exec('sudo', ['-n', 'poweroff'], { user: 'user', timeout: 15_000 });
    } catch {
      // The guest may already be gone; fall through to stop().
    }
    try {
      await Promise.race([vm.exited, sleep(10_000)]);
    } catch {
      // A halt/panic still stops the kernel.
    }
    // dispose() flushes the disk, stops the kernel worker, and only then
    // releases the cross-tab lock: a second writer must never be able to
    // start while this worker is still writing.
    await this.dispose();
    this.setStatus('stopped', 'Flaxia Theia is powered off.');
  }

  async reset(): Promise<void> {
    await this.shutdown();
    const bridge = this.#resolveNativeBridge();
    if (bridge) {
      const reset = await resetNativeTheiaDisk({
        bridge,
        accountId: this.#accountId,
        diskName: theiaDiskName(this.#accountId),
      }).catch((error) => {
        if (isNativeTheiaRunningError(error)) throw error;
        return false;
      });
      if (reset) {
        this.setStatus('stopped', 'Flaxia Theia was reset. Start it again.');
        return;
      }
    }
    if (!this.#mod) return;
    // shutdown() awaited the full stop, so nothing can write the store while
    // it is cleared.
    await this.#mod.resetDataDisk({
      name: theiaDiskName(this.#accountId),
      version: THEIA_DISK_VERSION,
      backend: 'idb',
    });
    this.setStatus('stopped', 'Flaxia Theia was reset. Start it again.');
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    this.detachTerminal();
    if (this.#displayMode) {
      this.#displayMode = null;
      this.#onDisplayChange?.(null);
    }
    const vm = this.#vm;
    this.#vm = null;
    await this.teardown(vm);
    const nativeDispose = this.#nativeDispose;
    this.#nativeDispose = null;
    if (nativeDispose) await nativeDispose().catch(() => {});
  }

  /**
   * Flush the disk, stop the worker, and only then let go of the lock. While
   * a boot is in flight the boot owns the lock: it stops its kernel (if any)
   * and releases the lock itself, so dispose() must not race it.
   */
  private async teardown(vm: TheiaKernel | null): Promise<void> {
    if (vm) {
      await this.stopKernel(vm);
      this.releaseDiskLock();
    } else if (!this.#booting) {
      // No boot is in flight, so nobody else would stop a kernel or let go
      // of the lock.
      this.releaseDiskLock();
    }
  }

  private setStatus(phase: TheiaPhase, message: string, progress: number | null = null): void {
    this.#status = { phase, message, progress };
    this.#onStatus(this.#status);
  }

  private log(line: string): void {
    if (this.#disposed) return;
    this.#onLog(line);
  }

  /** One writer per account disk (disk-lock.ts): two workers writing the same image would corrupt it. */
  private async acquireDiskLock(): Promise<void> {
    await this.#diskLock.acquire(`kwdisk:${theiaDiskName(this.#accountId)}`, (line) => this.log(line));
  }

  /** Release the cross-tab disk lock, whoever currently holds it. Idempotent. */
  private releaseDiskLock(): void {
    this.#diskLock.release();
  }

  /** Flush the data disk, then stop the kernel worker. */
  private async stopKernel(vm: TheiaKernel): Promise<void> {
    await vm.sync({ timeout: 5_000 }).catch(() => false);
    await vm.stop().catch(() => {});
  }

  private onProgress(progress: BootProgress): void {
    if (progress.stage === 'worker') {
      this.setStatus('booting', progress.jspi ? 'Starting the kernel worker…' : 'Worker has no JSPI.');
      return;
    }
    if (progress.stage === 'compile') {
      this.setStatus('booting', 'Compiling the kernel…');
      return;
    }
    if (progress.stage === 'memory') {
      this.setStatus('booting', 'Allocating guest memory…');
      return;
    }
    if (progress.stage === 'instantiate') {
      this.setStatus('booting', 'Instantiating the kernel…');
      return;
    }
    if (progress.stage === 'start') {
      this.setStatus('booting', 'Starting Linux…');
      return;
    }
    if ('loaded' in progress && 'total' in progress && progress.total > 0) {
      const ratio = Math.min(1, Math.max(0, progress.loaded / progress.total));
      const percent = Math.round(ratio * 100);
      this.setStatus('booting', `Loading ${progress.stage}… ${percent}%`, ratio);
    }
  }

  private async waitForGuest(vm: TheiaKernel): Promise<void> {
    // Back off from 50 ms to 500 ms (a guest that is ready soon is not kept
    // waiting half a second), with the same 180-attempt budget as before.
    let delay = 50;
    for (let attempt = 0; attempt < 180; attempt += 1) {
      if (this.#disposed) return;
      try {
        const result = await vm.exec('sh', ['-c', 'true'], { user: 'user', timeout: 2_000 });
        if (result.exitCode === 0) return;
      } catch {
        // kwtty is not serving yet; the boot is still in progress.
      }
      await sleep(delay);
      delay = Math.min(500, delay * 2);
    }
    throw new Error('Flaxia Theia user space did not become ready.');
  }

  private detachTerminal(): void {
    void this.#terminal?.close().catch(() => {});
    this.#terminal = null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
