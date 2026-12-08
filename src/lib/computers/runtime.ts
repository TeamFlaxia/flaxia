// Flaxia Computers portable runtime.
//
// unkernel supplies the wasm Linux kernel and the aarch64 user space; this
// module owns the Flaxia pieces: the account-scoped data disk, the Wisp
// network, the page-side Wayland desktop (wland, no Xfce and no X11), the
// cross-tab disk lock, and the app/terminal entry points. Input lives in
// wland and wterm; it is loaded only by /computers (the SDK import is
// dynamic).

import type {
  AudioOut,
  BootProgress,
  DisplayFrame,
  DisplayMode,
  Evdev,
  KernelHandle,
  Pty,
  SupportReport,
  VsockListener,
} from 'unkernel/web';
import type { Wland } from 'wland/client';
import { installFirefox, installMinecraft, launchFirefox, launchMinecraft, streamSession } from './apps.ts';
import { handleSource } from './buffers.ts';
import {
  COMPUTERS_CPUS,
  COMPUTERS_DISK_BYTES,
  COMPUTERS_DISK_VERSION,
  COMPUTERS_DISPLAY_HEIGHT,
  COMPUTERS_DISPLAY_WIDTH,
  COMPUTERS_MEMORY_MIB,
  COMPUTERS_NET_ROUTES,
  COMPUTERS_WAYLAND_PORT,
  computersDiskName,
} from './config.ts';
import { bootDisk } from './desktop-disk.ts';
import { DiskLock } from './shell/disk-lock.ts';
import { type ComputersTerminal, openTerminal as spawnTerminal } from './terminal.ts';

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
  /**
   * How far the boot is, 0 to 1, when the kernel reports a measurable step
   * (a download's bytes); null while it is indeterminate (compiling, starting).
   * The boot indicator draws it as a ring, as unkernel's does.
   */
  progress?: number | null;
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
  onDisplayChange?: (mode: DisplayMode | null) => void;
  onAudioChange?: () => void;
}

export class ComputersRuntime {
  readonly #accountId: string;
  readonly #imageUrl: string;
  readonly #wispServers: string[];
  readonly #desktop: HTMLElement;
  readonly #onStatus: (status: ComputersStatus) => void;
  readonly #onLog: (line: string) => void;
  readonly #onWindowsChange: () => void;
  readonly #onDisplayChange: (mode: DisplayMode | null) => void;
  readonly #onAudioChange: () => void;
  #mod: UnkernelModule | null = null;
  #vm: KernelHandle | null = null;
  #support: SupportReport | null = null;
  #wland: Wland | null = null;
  #listener: VsockListener | null = null;
  /** The Terminal window's sessions by tab id (terminal-tabs.ts). */
  #terminals = new Map<string, ComputersTerminal>();
  /** Sessions without a terminal (GUI apps, runDetached()): closed on dispose. */
  #detached = new Set<Pty>();
  #audio: AudioOut | null = null;
  #displayMode: DisplayMode | null = null;
  #diskLock = new DiskLock();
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
    this.#onDisplayChange = options.onDisplayChange ?? (() => {});
    this.#onAudioChange = options.onAudioChange ?? (() => {});
  }

  get status(): ComputersStatus {
    return this.#status;
  }

  /** The live page-side Wayland desktop, for reading the window list. */
  get wland(): Wland | null {
    return this.#wland;
  }

  /** The running kernel, for guest commands (the launcher's apps). Null while it boots or after it stops. */
  get kernel(): KernelHandle | null {
    return this.#vm;
  }

  /** What checkSupport() said about this browser, once boot() has asked. */
  get support(): SupportReport | null {
    return this.#support;
  }

  /** The window list (wland `windows()`); refreshed on `onWindowsChange`. */
  get windows(): Wland['windows'] extends () => infer W ? W : never {
    return (this.#wland?.windows() ?? []) as never;
  }

  /** The guest framebuffer's mode while a program has the display open, else null. */
  get displayMode(): DisplayMode | null {
    return this.#displayMode;
  }

  /** The guest's keyboard, mouse and tablet (needs a display). */
  get evdev(): Evdev | undefined {
    return this.#vm?.evdev;
  }

  get audioState(): 'idle' | 'waiting' | 'running' | 'unavailable' | 'closed' | undefined {
    return this.#audio?.state;
  }

  get audioPlaying(): boolean {
    return this.#audio?.playing ?? false;
  }

  /** Resume the guest's audio output from a click or key handler. */
  startAudio(): void {
    this.#audio?.resume();
  }

  /** The latest display frame as RGBA, or null with no display or no frame yet. */
  frame(out?: Uint8ClampedArray): DisplayFrame | null {
    return this.#vm?.frame(out) ?? null;
  }

  /** Ask the worker for a fresh frame (a round trip), or null with no display. */
  readFrame(out?: Uint8ClampedArray): Promise<DisplayFrame | null> {
    return this.#vm?.readFrame(out) ?? Promise.resolve(null);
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
      // The data disk is the desktop one: a new account boots from it, and
      // the disks of versions before it are cleared (nobody keeps them).
      const { name: diskName, template } = await bootDisk(
        mod,
        this.#accountId,
        (message) => this.setStatus('booting', message),
        (line) => this.log(line),
      );
      this.setStatus('booting', 'Booting Flaxia Computers…');
      // One audio sink per runtime: it survives kernel resets, so a newly
      // booted guest keeps playing through the same AudioContext.
      const audio = (this.#audio ??= mod.createAudioOut({
        onChange: () => this.#onAudioChange?.(),
        onPlaying: () => this.#onAudioChange?.(),
      }));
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
        display: { width: COMPUTERS_DISPLAY_WIDTH, height: COMPUTERS_DISPLAY_HEIGHT },
        onDisplay: (mode) => {
          this.#displayMode = mode;
          this.#onDisplayChange?.(mode);
        },
        sound: audio,
        // routes: Debian's plain-HTTP apt hosts are answered by the page's
        // fetch() from unkernel's CORS mirror (as on unkernel.dev); the rest
        // of the guest's TCP goes through Wisp.
        net: {
          kind: 'net',
          backend: { kind: 'wisp', servers: this.#wispServers, routes: { ...COMPUTERS_NET_ROUTES } },
        },
        disks: [
          {
            kind: 'data',
            template,
            name: diskName,
            version: COMPUTERS_DISK_VERSION,
            backend: 'idb',
            size: COMPUTERS_DISK_BYTES,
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

  /** A terminal on a fresh guest login shell (or running `command`), shown in `host`, as tab `id`. */
  async openTerminal(id: string, host: HTMLElement, command?: string): Promise<void> {
    if (!this.#vm) throw new Error('Flaxia Computers is not running');
    await this.closeTerminal(id);
    const terminal = await spawnTerminal(this.#vm, host, command);
    this.#terminals.set(id, terminal);
    terminal.focus();
  }

  /** Close tab `id`'s session (hangs up its shell). */
  async closeTerminal(id: string): Promise<void> {
    const terminal = this.#terminals.get(id);
    this.#terminals.delete(id);
    await terminal?.close();
  }

  /** Give tab `id`'s terminal the keyboard focus. */
  focusTerminal(id: string): void {
    this.#terminals.get(id)?.focus();
  }

  /** Fit tab `id`'s terminal to its host again. */
  fitTerminal(id: string): void {
    this.#terminals.get(id)?.fit();
  }

  /**
   * Run `command` in the background, without a terminal (a GUI app shows its
   * own window): its output goes to the log, and it is closed on dispose.
   */
  async runDetached(command: string): Promise<void> {
    const vm = this.#vm;
    if (!vm) throw new Error('Flaxia Computers is not running');
    const session = await vm.spawn('sh', ['-lc', `exec ${command}`], { user: 'user', pty: true });
    this.#detached.add(session);
    void session.ended?.finally(() => this.#detached.delete(session));
    streamSession(session, (line) => this.log(line), '[app]');
  }

  /** Install (once per disk) and start Minecraft 1.16.5 on the X display. */
  async openMinecraft(): Promise<void> {
    const vm = this.#vm;
    if (!vm) throw new Error('Flaxia Computers is not running');
    const ready = await vm.exec('sh', ['-c', 'test -x "$HOME/.flaxia-computers/mc.sh"'], {
      user: 'user',
      timeout: 5_000,
    });
    if (ready.exitCode !== 0) {
      const result = await installMinecraft(vm, (line) => this.log(line));
      if (!result.ok) throw new Error(result.message);
      this.log(result.message);
    }
    await launchMinecraft(vm, (line) => this.log(line));
  }

  /** Open an OpenCode terminal in `host`. */
  async openOpenCode(host: HTMLElement): Promise<void> {
    if (!this.#vm) throw new Error('Flaxia Computers is not running');
    await this.openTerminal('opencode', host, 'opencode');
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

  private setStatus(phase: ComputersPhase, message: string, progress: number | null = null): void {
    this.#status = { phase, message, progress };
    this.#onStatus(this.#status);
  }

  private log(line: string): void {
    if (this.#disposed) return;
    this.#onLog(line);
  }

  /** One writer per account disk (disk-lock.ts): two workers writing the same ext4 image would corrupt it. */
  private async acquireDiskLock(): Promise<void> {
    await this.#diskLock.acquire(`kwdisk:${computersDiskName(this.#accountId)}`, (line) => this.log(line));
  }

  /** Release the cross-tab disk lock, whoever currently holds it. Idempotent. */
  private releaseDiskLock(): void {
    this.#diskLock.release();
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
      const ratio = Math.min(1, Math.max(0, progress.loaded / progress.total));
      const percent = Math.round(ratio * 100);
      this.setStatus('booting', `Loading ${progress.stage}… ${percent}%`, ratio);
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
      // The page animates a minimized window into its taskbar button and hides
      // it itself (ComputersPage syncGuestVisibility), so the view must not
      // write the element's display.
      manageDisplay: false,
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
    for (const terminal of this.#terminals.values()) void terminal.close().catch(() => {});
    this.#terminals.clear();
    for (const session of this.#detached) void session.close().catch(() => {});
    this.#detached.clear();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
