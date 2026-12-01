// Range request handling for audio/video. Kept in its own module so the shared
// API helpers stay under the file-size ratchet limit.
export function parseRange(rangeHeader: string, fileSize: number): { start: number; end: number } | null {
  const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;

  let start = match[1] ? parseInt(match[1], 10) : undefined;
  let end = match[2] ? parseInt(match[2], 10) : undefined;

  if (start === undefined && end === undefined) return null;

  if (start === undefined) {
    start = Math.max(0, fileSize - end!);
    end = fileSize - 1;
  } else if (end === undefined) {
    end = fileSize - 1;
  }

  if (start > end || start < 0 || end >= fileSize) return null;

  return { start, end };
}
