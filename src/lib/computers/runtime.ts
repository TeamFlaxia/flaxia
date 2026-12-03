// Flaxia Computers portable runtime.
//
// unkernel supplies the wasm Linux kernel and the aarch64 user space; this
// module only owns the Flaxia-specific pieces: the account-scoped data disk,
// the framebuffer canvas, starting Xfce on X.Org's fbdev driver, and the
// cross-tab disk lock. Input lives in input.ts. It is loaded only by
// /computers (the SDK import is dynamic).

import type { BootProgress, Evdev, KernelHandle } from 'unkernel/web';
import {
  COMPUTERS_DISK_VERSION,
  COMPUTERS_DISPLAY_HEIGHT,
  COMPUTERS_DISPLAY_WIDTH,
  computersDiskName,
} from './config.ts';
import { attachInput } from './input.ts';

type UnkernelModule = typeof import('unkernel/web');

const XFCE_SETUP = `set -e
d="$HOME/.config/xfce4/xfconf/xfce-perchannel-xml"
mkdir -p "$d"
if [ ! -f "$d/xfce4-panel.xml" ] && [ -f /etc/xdg/xfce4/panel/default.xml ]; then
  cp /etc/xdg/xfce4/panel/default.xml "$d/xfce4-panel.xml"
fi
if [ ! -f "$d/xfwm4.xml" ]; then
  cat > "$d/xfwm4.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfwm4" version="1.0">
  <property name="general" type="empty">
    <property name="use_compositing" type="bool" value="false"/>
  </property>
</channel>
EOF
fi
if [ ! -f "$d/xsettings.xml" ]; then
  cat > "$d/xsettings.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xsettings" version="1.0">
  <property name="Net" type="empty">
    <property name="ThemeName" type="string" value="Adwaita-dark"/>
    <property name="IconThemeName" type="string" value="Adwaita"/>
  </property>
</channel>
EOF
fi`;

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
  canvas: HTMLCanvasElement;
  onStatus?: (status: ComputersStatus) => void;
  onLog?: (line: string) => void;
}

export class ComputersRuntime {
  readonly #accountId: string;
  readonly #imageUrl: string;
  readonly #canvas: HTMLCanvasElement;
  readonly #onStatus: (status: ComputersStatus) => void;
  readonly #onLog: (line: string) => void;
  #mod: UnkernelModule | null = null;
  #vm: KernelHandle | null = null;
  #evdev: Evdev | null = null;
  #raf = 0;
  #imageData: ImageData | null = null;
  #disposed = false;
  #cleanup: Array<() => void> = [];
  #releaseDiskLock: (() => void) | null = null;
  #booting = false;
  #status: ComputersStatus = { phase: 'idle', message: '' };

  constructor(options: ComputersRuntimeOptions) {
    this.#accountId = options.accountId;
    this.#imageUrl = options.imageUrl;
    this.#canvas = options.canvas;
    this.#onStatus = options.onStatus ?? (() => {});
    this.#onLog = options.onLog ?? (() => {});
  }

  get status(): ComputersStatus {
    return this.#status;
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
        display: { width: COMPUTERS_DISPLAY_WIDTH, height: COMPUTERS_DISPLAY_HEIGHT },
        memoryMiB: 2048,
        worker: true,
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
      this.startConsole(vm);
      this.startFrames();
      this.startInput(mod, vm);
      this.log('Kernel started; waiting for Flaxia Computers user space.');
      await this.waitForGuest(vm);
      if (this.#disposed) return;
      this.setStatus('starting', 'Starting Xfce…');
      await this.startXorg(vm);
      if (this.#disposed) return;
      this.startXfce(vm);
      this.setStatus('running', 'Flaxia Computers is ready.');
    } catch (error) {
      if (this.#disposed) return;
      const message = errorMessage(error);
      this.#onLog(message);
      void this.dispose();
      this.setStatus('error', message);
    } finally {
      this.#booting = false;
      if (!this.#vm) {
        // The boot ended without a running VM (unsupported, failed, or a
        // dispose() during boot): give the lock back. Where dispose() has
        // already released it, this is a no-op.
        this.releaseDiskLock();
      }
    }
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
    cancelAnimationFrame(this.#raf);
    this.#raf = 0;
    for (const cleanup of this.#cleanup.splice(0)) {
      try {
        cleanup();
      } catch {
        // Listener removal is best-effort during teardown.
      }
    }
    try {
      this.#evdev?.releaseAll();
    } catch {
      // The guest may already be gone.
    }
    const vm = this.#vm;
    this.#vm = null;
    this.#evdev = null;
    this.#imageData = null;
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
   * A pty is a pull stream: a program blocks once the window is full. Xorg
   * and Xfce print little, but they must still be read.
   */
  private drainPty(stream: ReadableStream<Uint8Array>, label: string): void {
    void (async () => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value?.byteLength) continue;
          pending += decoder.decode(value, { stream: true });
          const lines = pending.split(/\r?\n/);
          pending = lines.pop() ?? '';
          for (const line of lines) {
            const text = line.trim();
            if (text) this.log(`[${label}] ${text}`);
          }
        }
      } catch {
        // The kernel stopping ends the stream with an error; teardown ignores it.
      } finally {
        reader.releaseLock();
      }
    })();
  }

  /**
   * One writer per account disk. unkernel's data disk has its own IndexedDB
   * layout, but the page must hold the cross-tab lock: two workers writing the
   * same ext4 image would corrupt it.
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

  private async startXorg(vm: KernelHandle): Promise<void> {
    const xorg = await vm.spawn('sudo', ['-n', 'Xorg', ':0', '-ac', '-nolisten', 'tcp'], {
      user: 'user',
      pty: true,
    });
    this.drainPty(xorg.output, 'xorg');
    void xorg.ended.catch(() => {});
    const wait = await vm.spawn(
      'sh',
      ['-c', 'i=0; while [ ! -S /tmp/.X11-unix/X0 ]; do i=$((i+1)); [ $i -gt 160 ] && exit 1; sleep .25; done'],
      { user: 'user', pty: false },
    );
    const end = await wait.ended;
    if (end.type === 'exit' && end.code === 0) return;
    throw new Error('X.Org did not start.');
  }

  private startXfce(vm: KernelHandle): void {
    void (async () => {
      try {
        await vm.exec('install', ['-d', '-m', '700', '/tmp/flaxia-computers-runtime'], {
          user: 'user',
          timeout: 5_000,
        });
        await vm.exec('sh', ['-c', XFCE_SETUP], { user: 'user', timeout: 5_000 });
        const session = await vm.spawn('dbus-run-session', ['--', 'startxfce4'], {
          user: 'user',
          pty: true,
          env: {
            DISPLAY: ':0',
            HOME: '/home/user',
            XDG_RUNTIME_DIR: '/tmp/flaxia-computers-runtime',
            XDG_SESSION_TYPE: 'x11',
            GDK_BACKEND: 'x11',
            QT_QPA_PLATFORM: 'xcb',
            SDL_VIDEODRIVER: 'x11',
          },
        });
        this.drainPty(session.output, 'xfce');
        void session.ended
          .then((end) => {
            if (this.#disposed) return;
            if (end.type === 'exit' && end.code === 0) {
              this.setStatus('stopped', 'Xfce ended. Reload to start again.');
            } else {
              this.setStatus('error', 'Xfce ended unexpectedly.');
            }
          })
          .catch((error: unknown) => {
            if (!this.#disposed) this.setStatus('error', errorMessage(error));
          });
      } catch (error) {
        if (!this.#disposed) {
          const message = errorMessage(error);
          this.#onLog(message);
          void this.dispose();
          this.setStatus('error', message);
        }
      }
    })();
  }

  private startConsole(vm: KernelHandle): void {
    const decoder = new TextDecoder();
    let pending = '';
    const off = vm.onOutput((bytes) => {
      pending += decoder.decode(bytes, { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const text = line.trim();
        if (text) this.log(`[guest] ${text}`);
      }
    });
    this.#cleanup.push(off);
  }

  private startFrames(): void {
    const ctx = this.#canvas.getContext('2d');
    if (!ctx) {
      this.setStatus('error', 'This browser cannot create a 2D canvas.');
      return;
    }
    const draw = (): void => {
      if (this.#disposed || !this.#vm) return;
      const frame = this.#vm.frame();
      if (frame) {
        if (this.#canvas.width !== frame.width || this.#canvas.height !== frame.height) {
          this.#canvas.width = frame.width;
          this.#canvas.height = frame.height;
          this.#imageData = null;
        }
        if (!this.#imageData) this.#imageData = ctx.createImageData(frame.width, frame.height);
        this.#imageData.data.set(frame.data);
        ctx.putImageData(this.#imageData, 0, 0);
      }
      this.#raf = requestAnimationFrame(draw);
    };
    this.#raf = requestAnimationFrame(draw);
  }

  private startInput(mod: UnkernelModule, vm: KernelHandle): void {
    const evdev = vm.evdev;
    if (!evdev) return;
    this.#evdev = evdev;
    this.#cleanup.push(attachInput(this.#canvas, evdev, mod));
    this.log('Display and input attached.');
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
