// Flaxia Theia: one writer per account disk.
//
// Two kernel workers writing the same file system image would corrupt it, and
// Web Locks also covers two tabs of the page. The lock is held until release(),
// which the runtime calls only after the kernel worker has stopped.

export class DiskLock {
  #release: (() => void) | null = null;

  get held(): boolean {
    return !!this.#release;
  }

  /**
   * Take the exclusive lock `name`, waiting for it only if it is free
   * (`ifAvailable`): another holder rejects at once with a readable error.
   * Without Web Locks (or outside a browser) it logs and goes on unlocked.
   */
  async acquire(name: string, log: (line: string) => void): Promise<void> {
    if (typeof navigator === 'undefined') return;
    if (!navigator.locks) {
      log('Web Locks unavailable: another tab could open this Theia workspace at the same time.');
      return;
    }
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
    if (!acquired) throw new Error('This Theia workspace is already open in another tab.');
    this.#release = () => release();
  }

  /** Release the lock, whoever holds it. Idempotent. */
  release(): void {
    const release = this.#release;
    this.#release = null;
    release?.();
  }
}
