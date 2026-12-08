// Flaxia Computers: terminal sessions over the SDK's pty (kwtty in the guest).
//
// wterm renders and handles input in the page; the guest runs a login shell
// on its own pty. Output is a pull stream (vsock credit follows the reads),
// so it is read for as long as the session lasts.
import '@wterm/dom/css';
import { WTerm } from '@wterm/dom';
import type { KernelHandle, Pty } from 'unkernel/web';

const OPEN_TIMEOUT_MS = 30_000;
const TERM_OPTIONS = { scrollbackLines: 5_000, cursorBlink: true } as const;

export interface ComputersTerminal {
  focus(): void;
  /** Fit the terminal to its host again (after it was hidden or its window restored). */
  fit(): void;
  close(): Promise<void>;
}

/**
 * Mount a wterm into `host` and attach it to a fresh login shell (or run
 * `command` in that shell when one is given, e.g. `opencode`).
 */
export async function openTerminal(vm: KernelHandle, host: HTMLElement, command?: string): Promise<ComputersTerminal> {
  let session: Pty | null = null;
  let closed = false;
  const term = new WTerm(host, {
    ...TERM_OPTIONS,
    onData: (data: string) => {
      session?.write(data);
    },
    onBinary: (data: Uint8Array) => {
      session?.write(data);
    },
    onResize: (cols: number, rows: number) => {
      session?.resize(cols, rows);
    },
  });
  await term.init();
  const s = await vm.spawn(command ? 'sh' : undefined, command ? ['-lc', `exec ${command}`] : undefined, {
    cols: term.cols,
    rows: term.rows,
    timeout: OPEN_TIMEOUT_MS,
  });
  session = s;
  s.resize(term.cols, term.rows);
  void (async () => {
    const reader = s.output.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || closed) break;
        if (value?.byteLength) term.write(value);
      }
    } catch {
      // The session ended (the shell exited, or the kernel stopped).
    } finally {
      reader.releaseLock();
    }
  })();
  return {
    focus: () => term.focus(),
    fit: () => {
      term.fit();
      s.resize(term.cols, term.rows);
    },
    close: async () => {
      closed = true;
      term.destroy();
      await s.close().catch(() => {});
    },
  };
}
