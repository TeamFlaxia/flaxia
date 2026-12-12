// Client-side routing worker: prefetches Valhalla tiles over HTTP Range and
// runs the WebAssembly engine off the main thread.

import { loadValhalla, MemoryTileSource, type Valhalla } from '@adret-maps/valhalla-wasm';
import wasmUrl from '@adret-maps/valhalla-wasm/valhalla.wasm?url';
import {
  buildRouteResult,
  buildValhallaRequest,
  type RouteWorkerRequest,
  type RouteWorkerResponse,
  routeErrorMessage,
} from './route-protocol.js';
import { fetchRouteTiles, paddedRouteBounds, parseTarIndexFromRanges, type TarIndex } from './route-tiles.js';

interface EngineRecord {
  engine: Valhalla;
  tileSource: MemoryTileSource;
  index: TarIndex;
}

interface TileRecord {
  tileSource: MemoryTileSource;
  index: TarIndex;
}

const engines = new Map<string, EngineRecord>();
let queue: Promise<void> = Promise.resolve();

const scope = globalThis as unknown as {
  postMessage?: (message: RouteWorkerResponse) => void;
  addEventListener?: (type: 'message', listener: (event: MessageEvent<RouteWorkerRequest>) => void) => void;
};

function post(message: RouteWorkerResponse): void {
  scope.postMessage?.(message);
}

async function ensureTiles(
  record: TileRecord,
  packUrl: string,
  start: [number, number],
  end: [number, number],
  onProgress: (message: string) => void,
): Promise<boolean> {
  const before = record.tileSource.size;
  const { missing } = await fetchRouteTiles(packUrl, paddedRouteBounds(start, end), {
    index: record.index,
    tileSource: record.tileSource,
    onProgress,
  });
  if (missing.length > 0) {
    onProgress(`${missing.length} 個のルーティングタイルが見つかりません`);
  }
  return record.tileSource.size > before;
}

async function createEngine(
  packUrl: string,
  start: [number, number],
  end: [number, number],
  onProgress: (message: string) => void,
): Promise<EngineRecord> {
  onProgress('ルーティングデータを確認しています…');
  const index = await parseTarIndexFromRanges(packUrl);
  const tileSource = new MemoryTileSource();
  const tileRecord: TileRecord = { tileSource, index };
  await ensureTiles(tileRecord, packUrl, start, end, onProgress);
  onProgress('ルーティングエンジンを準備しています…');
  const engine = await loadValhalla({ tiles: tileSource, wasmUrl });
  return { engine, tileSource, index };
}

async function handleRoute(request: RouteWorkerRequest): Promise<void> {
  const progress = (message: string): void => {
    post({ id: request.id, type: 'progress', message });
  };

  try {
    let record = engines.get(request.packUrl);
    if (!record) {
      record = await createEngine(request.packUrl, request.start, request.end, progress);
      engines.set(request.packUrl, record);
    } else {
      const added = await ensureTiles(record, request.packUrl, request.start, request.end, progress);
      if (added) record.engine.reset();
    }

    progress('経路を計算しています…');
    const response = record.engine.route(buildValhallaRequest(request));
    post({ id: request.id, type: 'result', ...buildRouteResult(request.costing, response) });
  } catch (error) {
    post({ id: request.id, type: 'error', error: routeErrorMessage(error) });
  }
}

if (typeof scope.postMessage === 'function' && typeof scope.addEventListener === 'function') {
  scope.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.type !== 'route') return;
    queue = queue.then(() => handleRoute(data));
  });
}
