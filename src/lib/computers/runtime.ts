// Flaxia Computers portable runtime.
//
// unkernel supplies the wasm Linux kernel and the aarch64 user space; this
// module owns the Flaxia pieces: the account-scoped data disk, the Wisp
// network, the page-side Wayland desktop (wland, no Xfce and no X11), the
// cross-tab disk lock, and the app/terminal entry points. Input lives in
// wland and wterm; it is loaded only by /computers (the SDK import is
// dynamic).

import type { BootProgress, KernelHandle, VsockListener } from 'unkernel/web';
import type { Wland } from 'wland/client';
import { installFirefox, launchFirefox } from './apps.ts';
import { handleSource } from './buffers.ts';
import {
  COMPUTERS_CPUS,
  COMPUTERS_DISK_VERSION,
  COMPUTERS_MEMORY_MIB,
  COMPUTERS_WAYLAND_PORT,
  computersDiskName,
} from './config.ts';
import { type ComputersTerminal, openTerminal } from './terminal.ts';

type UnkernelModule = typeof import('unkernel/web');

export type ComputersPhase =
  | 'idle'
  | 'checking'
  | 'booting'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'unsupported'
  | 'error';

export interface ComputersStatus {
  phase: ComputersPhase;
  message: string;
}

export interface ComputersRuntimeOptions {
  accountId: string;
  imageUrl: string;
  wispServers: string[];
  /** The page element the Wayland desktop lives in (wland owns its children). */
  desktop: HTMLElement;
  onStatus?: (status: ComputersStatus) => void;
  onLog?: (line: string) => void;
  onWindowsChange?: () => void;
}

export class ComputersRuntime {
  readonly #accountId: string;
  readonly #imageUrl: string;
  readonly #wispServers: string[];
  readonly #desktop: HTMLElement;
  readonly #onStatus: (status: ComputersStatus) => void;
  readonly #onLog: (line: string) => void;
  readonly #onWindowsChange: () => void;
  #mod: UnkernelModule | null = null;
  #vm: KernelHandle | null = null;
  #wland: Wland | null = null;
  #listener: VsockListener | null = null;
  #terminal: ComputersTerminal | null = null;
  #releaseDiskLock: (() => void) | null = null;
  #booting = false;
  #disposed = false;
  #status: ComputersStatus = { phase: 'idle', message: '' };

  constructor(options: ComputersRuntimeOptions) {
    this.#accountId = options.accountId;
    this.#imageUrl = options.imageUrl;
    this.#wispServers = options.wispServers;
    this.#desktop = options.desktop;
    this.#onStatus = options.onStatus ?? (() => {});
    this.#onLog = options.onLog ?? (() => {});
    this.#onWindowsChange = options.onWindowsChange ?? (() => {});
  }

  get status(): ComputersStatus {
    return this.#status;
  }

  /** The live page-side Wayland desktop, for reading the window list. */
  get wland(): Wland | null {
    return this.#wland;
  }

  /** The window list (wland `windows()`); refreshed on `onWindowsChange`. */
  get windows(): Wland['windows'] extends () => infer W ? W : never {
    return (this.#wland?.windows() ?? []) as never;
  }

  async boot(): Promise<void> {
    if (this.#vm || this.#booting) return;
    this.#booting = true;
    this.#disposed = false;
    this.setStatus('checking', 'Checking browser support…');
    try {
      const mod = await import('unkernel/web');
      this.#mod = mod;
      const support = await mod.checkSupport();
      if (!support.ok) {
        this.setStatus('unsupported', support.problems.join('; '));
        return;
      }
      await this.acquireDiskLock();
      if (this.#disposed) {
        this.releaseDiskLock();
        return;
      }
      this.setStatus('booting', 'Booting Flaxia Computers…');
      const vm = await mod.createKernel({
        distro: this.#imageUrl,
        worker: true,
        memoryMiB: COMPUTERS_MEMORY_MIB,
        cpus: COMPUTERS_CPUS,
        // Wayland apps' buffers stay in guest memory (kwshm); the Wisp proxy
        // carries the guest's TCP; guest GL/Vulkan are lazy until first use.
        shm: true,
        gl: true,
        gpu: true,
        vk: true,
        net: { kind: 'net', backend: { kind: 'wisp', servers: this.#wispServers } },
        disks: [
          {
            kind: 'data',
            template: 'bundled',
            name: computersDiskName(this.#accountId),
            version: COMPUTERS_DISK_VERSION,
            backend: 'idb',
          },
        ],
        onProgress: (progress) => this.onProgress(progress),
      });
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
      this.log('Kernel started; waiting for Flaxia Computers user space.');
      await this.waitForGuest(vm);
      if (this.#disposed) return;
      this.setStatus('starting', 'Starting the desktop…');
      await this.attachDesktop(vm);
      if (this.#disposed) return;
      this.setStatus('running', 'Flaxia Computers is ready.');
    } catch (error) {
      if (this.#disposed) return;
      const message = errorMessage(error);
      this.#onLog(message);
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

  /** A terminal on a fresh guest login shell, shown in `host`. */
  async openTerminal(host: HTMLElement): Promise<void> {
    if (!this.#vm) throw new Error('Flaxia Computers is not running');
    await this.#terminal?.close();
    this.#terminal = await openTerminal(this.#vm, host);
    this.#terminal.focus();
  }

  /** Install (once per disk) and start Firefox as a Wayland window. */
  async openFirefox(): Promise<void> {
    const vm = this.#vm;
    if (!vm) throw new Error('Flaxia Computers is not running');
    const installed = await vm.exec('sh', ['-c', 'command -v firefox-esr'], { user: 'user', timeout: 5_000 });
    if (installed.exitCode !== 0) {
      const result = await installFirefox(vm, (line) => this.log(line));
      if (!result.ok) throw new Error(result.message);
      this.log(result.message);
    }
    await launchFirefox(vm, (line) => this.log(line));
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
    this.setStatus('stopped', 'Flaxia Computers is powered off.');
  }

  async reset(): Promise<void> {
    await this.shutdown();
    if (!this.#mod) return;
    // shutdown() awaited the full stop, so nothing can write the store while
    // it is cleared.
    await this.#mod.resetDataDisk({
      name: computersDiskName(this.#accountId),
      version: COMPUTERS_DISK_VERSION,
      backend: 'idb',
    });
    this.setStatus('stopped', 'Flaxia Computers was reset. Start it again.');
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    this.detachDesktop();
    const vm = this.#vm;
    this.#vm = null;
    await this.teardown(vm);
  }

  /**
   * Flush the disk, stop the worker, and only then let go of the lock. While
   * a boot is in flight the boot owns the lock: it stops its kernel (if any)
   * and releases the lock itself, so dispose() must not race it.
   */
  private async teardown(vm: KernelHandle | null): Promise<void> {
    if (vm) {
      await this.stopKernel(vm);
      this.releaseDiskLock();
    } else if (!this.#booting) {
      // No boot is in flight, so nobody else would stop a kernel or let go
      // of the lock.
      this.releaseDiskLock();
    }
  }

  private setStatus(phase: ComputersPhase, message: string): void {
    this.#status = { phase, message };
    this.#onStatus(this.#status);
  }

  private log(line: string): void {
    if (this.#disposed) return;
    this.#onLog(line);
  }

  /**
   * One writer per account disk: two workers writing the same ext4 image
   * would corrupt it. Web Locks also covers two tabs of this page.
   */
  private async acquireDiskLock(): Promise<void> {
    if (typeof navigator === 'undefined') return;
    if (!navigator.locks) {
      // unkernel itself falls back to a BroadcastChannel probe; here the
      // reader is just told that the disk is unprotected in this browser.
      this.log('Web Locks unavailable: another tab could open this PC at the same time.');
      return;
    }
    const name = `kwdisk:${computersDiskName(this.#accountId)}`;
    let release!: () => void;
    let acquired = false;
    await new Promise<void>((resolve) => {
      void navigator.locks.request(name, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
        if (!lock) {
          resolve();
          return;
        }
        acquired = true;
        resolve();
        await new Promise<void>((done) => {
          release = done;
        });
      });
    });
    if (!acquired) throw new Error('This PC is already open in another tab.');
    this.#releaseDiskLock = () => release();
  }

  /** Release the cross-tab disk lock, whoever currently holds it. Idempotent. */
  private releaseDiskLock(): void {
    const release = this.#releaseDiskLock;
    this.#releaseDiskLock = null;
    release?.();
  }

  /** Flush the data disk, then stop the kernel worker. */
  private async stopKernel(vm: KernelHandle): Promise<void> {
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
      const percent = Math.min(100, Math.round((progress.loaded / progress.total) * 100));
      this.setStatus('booting', `Loading ${progress.stage}… ${percent}%`);
    }
  }

  private async waitForGuest(vm: KernelHandle): Promise<void> {
    for (let attempt = 0; attempt < 180; attempt += 1) {
      if (this.#disposed) return;
      try {
        const result = await vm.exec('sh', ['-c', 'true'], { user: 'user', timeout: 2_000 });
        if (result.exitCode === 0) return;
      } catch {
        // kwtty is not serving yet; the boot is still in progress.
      }
      await sleep(500);
    }
    throw new Error('Flaxia Computers user space did not become ready.');
  }

  /**
   * Listen for the guest's wland relay and show its windows. wland owns the
   * desktop element's children and its own window manager (titlebars, drag,
   * resize, Alt+F9/F10/F11), so the page draws no X11 and no Xfce.
   */
  private async attachDesktop(vm: KernelHandle): Promise<void> {
    if (!vm.vsock || !vm.shm) throw new Error('Flaxia Computers needs vsock and kwshm.');
    const listener = vm.vsock.listen(COMPUTERS_WAYLAND_PORT);
    this.#listener = listener;
    const [wland, wasmModule] = await Promise.all([import('wland/client'), import('wland/wland.wasm?url')]);
    const desktop = await wland.createWland({
      container: this.#desktop,
      wasm: wasmModule.default,
      link: wland.createStreamLink(listener),
      buffers: handleSource(vm),
      onWindowsChange: () => this.#onWindowsChange(),
      // The built-in window manager draws client-side frames and owns the
      // Alt+drag / Alt+F9/F10/F11 bindings; the page's chrome stays outside.
      decorations: 'client',
    });
    this.#wland = desktop;
    this.log('Desktop attached; Wayland apps show as windows in this page.');
  }

  private detachDesktop(): void {
    try {
      this.#wland?.dispose();
    } catch {
      // The desktop may already be gone with the kernel.
    }
    this.#wland = null;
    this.#onWindowsChange();
    try {
      this.#listener?.close();
    } catch {
      // Best effort during teardown.
    }
    this.#listener = null;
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
