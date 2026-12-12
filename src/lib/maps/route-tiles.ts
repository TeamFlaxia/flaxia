// Valhalla routing tiles from a per-city tar pack.
//
// The pack endpoint serves an uncompressed tar and supports HTTP Range, so the
// browser never downloads the whole archive: this module walks the tar headers
// with small range reads, then fetches only the graph tiles a route needs.

import { type Bounds, MemoryTileSource, tilesInBounds } from '@adret-maps/valhalla-wasm';

const TAR_BLOCK = 512;
const READ_CHUNK = 1024 * 1024;
const DEFAULT_PADDING = 0.05;
const DEFAULT_MAX_TILES = 300;

export interface TarEntry {
  offset: number;
  size: number;
}

export interface TarIndex {
  entries: Map<string, TarEntry>;
  totalSize: number;
}

export type TarRangeFetcher = (start: number, end: number) => Promise<Uint8Array>;

export interface FetchRouteTilesOptions {
  maxTiles?: number;
  levels?: readonly number[];
  tileSource?: MemoryTileSource;
  index?: TarIndex;
  fetchRange?: TarRangeFetcher;
  onProgress?: (message: string) => void;
}

export interface FetchRouteTilesResult {
  tileSource: MemoryTileSource;
  missing: string[];
  bytes: number;
}

/** The padded bounding box of a start/end pair, clamped to valid coordinates. */
export function paddedRouteBounds(start: [number, number], end: [number, number], padding = DEFAULT_PADDING): Bounds {
  return {
    west: Math.max(-180, Math.min(start[0], end[0]) - padding),
    south: Math.max(-90, Math.min(start[1], end[1]) - padding),
    east: Math.min(180, Math.max(start[0], end[0]) + padding),
    north: Math.min(90, Math.max(start[1], end[1]) + padding),
  };
}

/** Tiles covering a bounding box, deduplicated by path. */
export function tilesForBounds(
  bounds: Bounds,
  levels?: readonly number[],
): { level: number; id: number; path: string }[] {
  const seen = new Set<string>();
  const result: { level: number; id: number; path: string }[] = [];
  for (const tile of tilesInBounds(bounds, levels)) {
    if (seen.has(tile.path)) continue;
    seen.add(tile.path);
    result.push(tile);
  }
  return result;
}

/** Normalize a tar entry name to a Valhalla tile path. */
export function normalizeTarPath(path: string): string {
  let normalized = path.replace(/\\/g, '/');
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  while (normalized.startsWith('/')) normalized = normalized.slice(1);
  if (normalized.startsWith('valhalla_tiles/')) normalized = normalized.slice('valhalla_tiles/'.length);
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  return normalized;
}

/**
 * Parse the tar index through HTTP Range requests.
 *
 * Walks ustar headers (including the `prefix` field and PAX `path` records),
 * skipping file bodies, and returns each regular file's byte offset and size.
 */
export async function parseTarIndexFromRanges(url: string, fetchRange?: TarRangeFetcher): Promise<TarIndex> {
  const reader = new RangeReader(fetchRange ?? ((start, end) => fetchRangeFromUrl(url, start, end)));
  const entries = new Map<string, TarEntry>();
  let offset = 0;
  let pendingPath: string | null = null;

  for (;;) {
    const header = await reader.read(offset, TAR_BLOCK);
    if (header.byteLength < TAR_BLOCK) {
      return { entries, totalSize: offset + header.byteLength };
    }
    if (isZeroBlock(header)) {
      const second = await reader.read(offset + TAR_BLOCK, TAR_BLOCK);
      return { entries, totalSize: offset + TAR_BLOCK + second.byteLength };
    }

    const size = readTarSize(header);
    const type = String.fromCharCode(header[156] || 48);
    const name = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 155);
    const dataOffset = offset + TAR_BLOCK;
    const nextOffset = dataOffset + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;

    if (type === 'x' || type === 'g') {
      const data = await reader.read(dataOffset, size);
      const records = parsePaxRecords(data);
      if (type === 'x' && records.path) pendingPath = records.path;
    } else if (type === 'L') {
      const data = await reader.read(dataOffset, size);
      pendingPath = new TextDecoder().decode(data).replace(/\0+$/, '');
    } else {
      const rawName = pendingPath ?? (prefix ? `${prefix}/${name}` : name);
      pendingPath = null;
      if (type === '0' || type === '\0') {
        const path = normalizeTarPath(rawName);
        if (path && path !== 'index.bin' && size > 0) {
          entries.set(path, { offset: dataOffset, size });
        }
      }
    }

    offset = nextOffset;
  }
}

/** Fetch the graph tiles for a bounding box into a {@link MemoryTileSource}. */
export async function fetchRouteTiles(
  packUrl: string,
  bounds: Bounds,
  options: FetchRouteTilesOptions = {},
): Promise<FetchRouteTilesResult> {
  const {
    maxTiles = DEFAULT_MAX_TILES,
    levels,
    tileSource = new MemoryTileSource(),
    index,
    fetchRange,
    onProgress,
  } = options;

  const tiles = tilesForBounds(bounds, levels);
  if (tiles.length > maxTiles) {
    throw new Error(
      `ルート範囲が広すぎます（${tiles.length} タイル、上限 ${maxTiles}）。より短いルートを指定してください。`,
    );
  }

  const needed = tiles.filter((tile) => !tileSource.has(tile.path));
  if (needed.length === 0) return { tileSource, missing: [], bytes: 0 };

  const tarIndex = index ?? (await parseTarIndexFromRanges(packUrl, fetchRange));
  const readRange = fetchRange ?? ((start, end) => fetchRangeFromUrl(packUrl, start, end));
  const missing: string[] = [];
  let bytes = 0;
  let loaded = 0;

  for (const tile of needed) {
    const entry = tarIndex.entries.get(tile.path);
    if (!entry) {
      missing.push(tile.path);
      continue;
    }
    loaded += 1;
    onProgress?.(`ルーティングタイルを取得中… ${loaded}/${needed.length}`);
    const data = await readRange(entry.offset, entry.offset + entry.size - 1);
    if (data.byteLength === 0) {
      missing.push(tile.path);
      continue;
    }
    tileSource.set(tile.path, data);
    bytes += data.byteLength;
  }

  return { tileSource, missing, bytes };
}

async function fetchRangeFromUrl(url: string, start: number, end: number): Promise<Uint8Array> {
  const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
  if (response.status === 416) return new Uint8Array(0);
  if (!response.ok) throw new Error(`地図パックを取得できませんでした（HTTP ${response.status}）`);
  const buffer = new Uint8Array(await response.arrayBuffer());
  // A server that ignores Range returns the whole object; cut the requested window.
  if (response.status === 200 && buffer.byteLength > end - start + 1) {
    return buffer.slice(start, end + 1);
  }
  return buffer;
}

class RangeReader {
  readonly #fetchRange: TarRangeFetcher;
  #buffer: Uint8Array = new Uint8Array(0);
  #start = 0;

  constructor(fetchRange: TarRangeFetcher) {
    this.#fetchRange = fetchRange;
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    if (length <= 0) return new Uint8Array(0);
    const local = offset - this.#start;
    if (local >= 0 && local + length <= this.#buffer.byteLength) {
      return this.#buffer.subarray(local, local + length);
    }

    const chunk = await this.#fetchRange(offset, offset + Math.max(length, READ_CHUNK) - 1);
    this.#buffer = chunk;
    this.#start = offset;
    return chunk.byteLength > length ? chunk.subarray(0, length) : chunk;
  }
}

function readTarSize(header: Uint8Array): number {
  const field = header.subarray(124, 136);
  if (field[0] & 0x80) {
    let value = 0;
    for (let i = 1; i < field.length; i++) value = value * 256 + field[i];
    return value;
  }
  const text = readCString(header, 124, 12).trim();
  return text ? Number.parseInt(text, 8) : 0;
}

function readCString(bytes: Uint8Array, start: number, length: number): string {
  let end = start;
  while (end < start + length && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(start, end));
}

function isZeroBlock(block: Uint8Array): boolean {
  if (block.byteLength === 0) return false;
  for (const byte of block) {
    if (byte !== 0) return false;
  }
  return true;
}

function parsePaxRecords(data: Uint8Array): Record<string, string> {
  const text = new TextDecoder().decode(data);
  const records: Record<string, string> = {};
  let offset = 0;

  while (offset < text.length) {
    const space = text.indexOf(' ', offset);
    if (space < 0) break;
    const length = Number.parseInt(text.slice(offset, space), 10);
    if (!Number.isFinite(length) || length <= 0 || offset + length > text.length) break;
    const record = text.slice(space + 1, offset + length).replace(/\n$/, '');
    const equals = record.indexOf('=');
    if (equals > 0) records[record.slice(0, equals)] = record.slice(equals + 1);
    offset += length;
  }

  return records;
}
