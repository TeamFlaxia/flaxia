// Classification of data-disk errors for the Theia runtime.
//
// Booting must never clear a user's data disk just because createKernel()
// failed for some other reason (missing image, unsupported browser, worker
// error). Only unkernel's explicit format/fenced error
// (DataDiskFormatError) is safe to recover automatically; every other case
// surfaces the error and leaves the disk for the user to reset explicitly
// after confirmation.

/**
 * True only for unkernel's explicit data-disk format/identity error (including
 * when wrapped as `cause`). Never true for arbitrary kernel/boot failures.
 */
export function isDataDiskResetError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (!current || typeof current !== 'object') return false;
    const candidate = current as { name?: unknown; cause?: unknown };
    if (candidate.name === 'DataDiskFormatError') return true;
    if (candidate.cause === current || candidate.cause === undefined) return false;
    current = candidate.cause;
  }
  return false;
}
