// HTTP Range parsing for the Computers distro image.
//
// unkernel reads the image lazily with single byte ranges (`bytes=start-end`)
// and requires a 206 + Content-Range answer, so the endpoint forwards the
// requested window to R2 instead of streaming the whole 74 MiB file.

export interface ByteRange {
  offset: number;
  length: number;
}

/**
 * Parse one `Range: bytes=...` header against an object size.
 *
 * - `null`: no header, another unit, or a multi-range request - callers should
 *   serve the whole object (RFC 9110 lets a server ignore Range).
 * - `'invalid'`: a bytes range that cannot be satisfied (416).
 */
export function parseByteRange(header: string | null, size: number): ByteRange | null | 'invalid' {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, startText, endText] = match;
  if (size <= 0 || (!startText && !endText)) return 'invalid';

  if (!startText) {
    // Suffix range: the last N bytes.
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }

  const start = Number(startText);
  if (!Number.isSafeInteger(start) || start >= size) return 'invalid';
  const end = endText ? Number(endText) : size - 1;
  if (!Number.isSafeInteger(end) || end < start) return 'invalid';
  return { offset: start, length: Math.min(end, size - 1) - start + 1 };
}
