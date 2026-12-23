import { Unzip, UnzipInflate, unzipSync } from 'fflate';
import {
  findEntryPath,
  MAX_FILES,
  MAX_TOTAL_BYTES,
  MAX_ZIP_BYTES,
  mimeType,
  validateFiles,
  validatePath,
} from '../../sandbox/game-loader/protocol.js';

export interface ArchiveFile {
  path: string;
  bytes: ArrayBuffer;
}

/** Expand a complete archive in one pass (native downloads and small uploads). */
export function unzipArchive(buffer: ArrayBuffer): { files: ArchiveFile[]; entry: string } {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength > MAX_ZIP_BYTES) throw new Error('ZIP exceeds 128 MB');
  let total = 0;
  let count = 0;
  const seen = new Set<string>();
  const unpacked = unzipSync(new Uint8Array(buffer), {
    filter(file) {
      if (++count > MAX_FILES) throw new Error('Too many ZIP entries');
      if (file.name.endsWith('/')) {
        if (!validatePath(file.name.slice(0, -1))) throw new Error('Invalid ZIP directory');
        return false;
      }
      if (!validatePath(file.name) || !mimeType(file.name)) throw new Error('Unsupported ZIP path or file type');
      if (seen.has(file.name)) throw new Error('Duplicate ZIP entry');
      seen.add(file.name);
      total += file.originalSize;
      if (total > MAX_TOTAL_BYTES) throw new Error('Expanded ZIP exceeds the size limit');
      return true;
    },
  });
  const files = Object.entries(unpacked).map(([path, bytes]) => ({ path, bytes: new Uint8Array(bytes).buffer }));
  return { files, entry: validateFiles(files) };
}

/**
 * Expand an archive while it downloads: each file is handed to `onFile` as
 * soon as its bytes are complete, so inflation overlaps the network instead
 * of starting after the last byte. Resolves with the entry point.
 *
 * Rejections use the same policy as the one-shot path (paths, MIME types,
 * file count, expanded and compressed size caps), so a stream can never
 * smuggle in an entry the full-archive validation would reject.
 */
export async function streamArchive(
  stream: ReadableStream<Uint8Array>,
  onFile: (file: ArchiveFile) => void,
  { expectedBytes }: { expectedBytes?: number } = {},
): Promise<string> {
  const seen = new Set<string>();
  const paths: string[] = [];
  let total = 0;
  let count = 0;
  let received = 0;
  let failure: Error | null = null;
  const fail = (error: unknown) => {
    failure ??= error instanceof Error ? error : new Error('ZIP extraction failed');
  };

  const unzipper = new Unzip((file) => {
    if (failure) return;
    try {
      // Directory entries count toward the entry cap, exactly as the one-shot
      // filter does.
      if (++count > MAX_FILES) throw new Error('Too many ZIP entries');
      if (file.name.endsWith('/')) {
        if (!validatePath(file.name.slice(0, -1))) throw new Error('Invalid ZIP directory');
        return;
      }
      if (!validatePath(file.name) || !mimeType(file.name)) throw new Error('Unsupported ZIP path or file type');
      if (seen.has(file.name)) throw new Error('Duplicate ZIP entry');
      seen.add(file.name);
      const chunks: Uint8Array[] = [];
      let size = 0;
      file.ondata = (error, chunk, final) => {
        if (failure) return;
        if (error) {
          fail(error);
          return;
        }
        if (chunk) {
          chunks.push(chunk);
          size += chunk.length;
          total += chunk.length;
          if (total > MAX_TOTAL_BYTES) {
            fail(new Error('Expanded ZIP exceeds the size limit'));
            return;
          }
        }
        if (!final) return;
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const part of chunks) {
          bytes.set(part, offset);
          offset += part.length;
        }
        paths.push(file.name);
        onFile({ path: file.name, bytes: bytes.buffer });
      };
      file.start();
    } catch (error) {
      fail(error);
    }
  });
  unzipper.register(UnzipInflate);

  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || failure) break;
      received += value.length;
      if (received > MAX_ZIP_BYTES) throw new Error('ZIP exceeds 128 MB');
      unzipper.push(value);
    }
    if (!failure) unzipper.push(new Uint8Array(0), true);
  } catch (error) {
    fail(error);
  } finally {
    if (failure) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (failure) throw failure;
  // A clean end can still be a truncated archive when the cut lands on an
  // entry boundary; the declared length is the only end-to-end check.
  if (expectedBytes !== undefined && received !== expectedBytes) throw new Error('ZIP archive is incomplete');
  return findEntryPath(paths);
}
