// Typed client for the routing worker.

import type {
  RouteRequestPayload,
  RouteResultPayload,
  RouteWorkerRequest,
  RouteWorkerResponse,
} from './route-protocol.js';

export interface RouteClient {
  route(request: RouteRequestPayload, onProgress?: (message: string) => void): Promise<RouteResultPayload>;
  dispose(): void;
}

interface PendingRequest {
  resolve: (result: RouteResultPayload) => void;
  reject: (error: Error) => void;
  onProgress?: (message: string) => void;
}

/** Lazily spawn the module worker; only valid in the browser. */
export function openRouteClient(): RouteClient {
  let worker: Worker | null = null;
  let nextId = 1;
  const pending = new Map<number, PendingRequest>();

  function rejectAll(error: Error): void {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  }

  function handleMessage(event: MessageEvent<RouteWorkerResponse>): void {
    const message = event.data;
    const request = pending.get(message.id);
    if (!request) return;

    if (message.type === 'progress') {
      request.onProgress?.(message.message);
      return;
    }

    pending.delete(message.id);
    if (message.type === 'error') {
      request.reject(new Error(message.error));
      return;
    }

    const { geometry, distanceKm, durationSec, mode, instructions } = message;
    request.resolve({
      geometry,
      distanceKm,
      durationSec,
      mode,
      instructions: instructions ?? [],
    });
  }

  function handleError(event: ErrorEvent): void {
    rejectAll(new Error(event.message || 'ルート計算ワーカーでエラーが発生しました'));
  }

  function ensureWorker(): Worker {
    if (worker) return worker;
    if (typeof window === 'undefined' || typeof Worker === 'undefined') {
      throw new Error('ルート検索はブラウザでのみ利用できます');
    }
    worker = new Worker(new URL('./route-worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);
    return worker;
  }

  return {
    route(request, onProgress) {
      return new Promise<RouteResultPayload>((resolve, reject) => {
        let instance: Worker;
        try {
          instance = ensureWorker();
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }

        const id = nextId++;
        pending.set(id, { resolve, reject, onProgress });
        const message: RouteWorkerRequest = {
          id,
          type: 'route',
          packUrl: request.packUrl,
          start: request.start,
          end: request.end,
          costing: request.costing,
        };

        try {
          instance.postMessage(message);
        } catch (error) {
          pending.delete(id);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },

    dispose() {
      rejectAll(new Error('ルート検索を終了しました'));
      if (worker) {
        worker.removeEventListener('message', handleMessage);
        worker.removeEventListener('error', handleError);
        worker.terminate();
        worker = null;
      }
    },
  };
}
