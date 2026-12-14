// Global routing fallback: build a graph from OpenFreeMap's OpenMapTiles
// vector tiles and route with omt-router in the browser, without a prebuilt
// per-city pack.
//
// The pure helpers live in `omt-route-core.ts`; this module owns the browser
// bits (TileJSON fetch, the omt-router import) and is only imported from the
// maps page bundle.

import { route as computeRoute } from 'omt-router';
import {
  type OmtLngLat,
  type OmtRouteMode,
  omtEngineMode,
  omtRouteErrorMessage,
  routeLengthKm,
  tileTemplateFromTileJson,
} from './omt-route-core.js';

export const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';

// OpenFreeMap publishes OpenMapTiles up to z14. Requesting z15 returns no
// tiles and every mode fails with `no_node`.
const OMT_ZOOM = 14;
// Endpoints may sit a little off the road (station plazas, parks); 1000 m is
// the widest snap that still yields usable routes in the packed test cases.
const OMT_MAX_SNAP_DISTANCE_M = 1000;

let tileTemplatePromise: Promise<string> | null = null;

/** Fetch the OpenFreeMap TileJSON once and reuse its tile template. */
export function loadOmtTileTemplate(): Promise<string> {
  if (!tileTemplatePromise) {
    tileTemplatePromise = (async () => {
      const response = await fetch(OPENFREEMAP_TILEJSON_URL);
      if (!response.ok) throw new Error('地図タイルの取得先を読み込めませんでした');
      return tileTemplateFromTileJson(await response.json());
    })().catch((error: unknown) => {
      // Do not cache a failed fetch; the next attempt should retry.
      tileTemplatePromise = null;
      throw error;
    });
  }
  return tileTemplatePromise;
}

export interface OmtRouteRequest {
  /** `[lng, lat]` like the Valhalla client. */
  start: OmtLngLat;
  end: OmtLngLat;
  mode: OmtRouteMode;
  onProgress?: (message: string) => void;
}

export interface OmtRoute {
  geometry: { type: 'LineString'; coordinates: OmtLngLat[] };
  distanceKm: number;
  durationSec: number;
  mode: OmtRouteMode;
  engine?: string;
}

/**
 * Route between two points with omt-router over OpenFreeMap vector tiles.
 * Throws a user-facing Japanese error when the router cannot find a path.
 */
export async function omtRouteWith(request: OmtRouteRequest): Promise<OmtRoute> {
  request.onProgress?.('道路データを読み込んでいます…');
  const urlTemplate = await loadOmtTileTemplate();
  request.onProgress?.('ルートを計算しています…');

  const result = await computeRoute(request.start, request.end, omtEngineMode(request.mode), urlTemplate, {
    costField: 'travelTime',
    zoom: OMT_ZOOM,
    maxAcceptableSnapDistanceM: OMT_MAX_SNAP_DISTANCE_M,
  });

  if (!result.found || result.coordinates.length < 2) {
    throw new Error(omtRouteErrorMessage(result.reason));
  }

  return {
    geometry: { type: 'LineString', coordinates: result.coordinates },
    // omt-router reports cost in seconds for `costField: 'travelTime'`.
    distanceKm: routeLengthKm(result.coordinates),
    durationSec: result.cost,
    mode: request.mode,
    engine: result.engine,
  };
}
