// Pure helpers for the global omt-router routing path.
//
// Kept free of browser-only imports (fetch, Web Workers, vector-tile decoders)
// so the Node test suite can import this module directly.

export type OmtRouteMode = 'auto' | 'pedestrian' | 'bicycle';

/** The mode strings omt-router itself understands. */
export type OmtEngineMode = 'car' | 'pedestrian' | 'bicycle';

/** `[longitude, latitude]`, the order GeoJSON and MapLibre use. */
export type OmtLngLat = [number, number];

const EARTH_RADIUS_KM = 6371.0088;

/** Map the app's route modes onto omt-router's engine modes. */
export function omtEngineMode(mode: OmtRouteMode): OmtEngineMode {
  return mode === 'auto' ? 'car' : mode;
}

/** Great-circle distance between two `[lng, lat]` points in kilometres. */
export function haversineKm(from: OmtLngLat, to: OmtLngLat): number {
  const toRad = Math.PI / 180;
  const lat1 = from[1] * toRad;
  const lat2 = to[1] * toRad;
  const dLat = (to[1] - from[1]) * toRad;
  const dLon = (to[0] - from[0]) * toRad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Total length of a route line in kilometres, summed segment by segment. */
export function routeLengthKm(coordinates: readonly OmtLngLat[]): number {
  let total = 0;
  for (let index = 1; index < coordinates.length; index++) {
    const previous = coordinates[index - 1];
    const next = coordinates[index];
    if (previous && next) total += haversineKm(previous, next);
  }
  return total;
}

/** A short Japanese message for a failed omt-router result. */
export function omtRouteErrorMessage(reason?: string | null): string {
  switch (reason) {
    case 'poor_snap':
      return '出発地または目的地が道路から離れています';
    case 'no_node':
      return 'この地域の道路データが見つかりませんでした';
    default:
      return 'ルートが見つかりませんでした';
  }
}

/**
 * Pick the routing tile template out of an OpenFreeMap TileJSON document.
 * Throws when the document has no usable `tiles[0]`.
 */
export function tileTemplateFromTileJson(value: unknown): string {
  const tiles = isRecord(value) && Array.isArray(value.tiles) ? value.tiles : [];
  const template = tiles.find((entry): entry is string => typeof entry === 'string' && entry.length > 0);
  if (!template) throw new Error('地図タイルの取得先が見つかりませんでした');
  return template;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
