// Shared guest shell helper for Theia tools and panels: run a command inside
// the Alpine guest via `kernel.exec`, mapping guest timeouts to exit code 124.
import type { KernelHandle } from 'unkernel/web';
import type { TheiaGuestExec } from './dev-tools.ts';

export function createTheiaGuestExec(getKernel: () => KernelHandle | null): TheiaGuestExec {
  return async (cmd, options) => {
    const kernel = getKernel();
    if (!kernel) throw new Error('Flaxia Theia is not running');
    try {
      const result = await kernel.exec('sh', ['-c', cmd], {
        user: 'user',
        timeout: options.timeoutMs,
        signal: options.signal,
      });
      return { exitCode: result.exitCode ?? 1, stdout: result.stdout, stderr: result.stderr };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (/timed?\s*out|timeout/i.test(message)) {
        return { exitCode: 124, stdout: '', stderr: message, timedOut: true };
      }
      throw error;
    }
  };
}

/** Svelte-safe alias (a non-`create*` name) for the guest exec factory. */
export function theiaGuestExec(getKernel: () => KernelHandle | null): TheiaGuestExec {
  return createTheiaGuestExec(getKernel);
}
