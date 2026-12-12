// Shared routing protocol helpers.
//
// Kept free of browser and WebAssembly imports so the worker, the client and
// the Node test suite can all use the same request/response shapes.

export type RouteMode = 'auto' | 'pedestrian' | 'bicycle';

/** `[longitude, latitude]`, the order GeoJSON and MapLibre use. */
export type LngLat = [number, number];

export interface RouteGeometry {
  type: 'LineString';
  coordinates: LngLat[];
}

export interface RouteRequestPayload {
  packUrl: string;
  start: LngLat;
  end: LngLat;
  costing: RouteMode;
}

export interface RouteWorkerRequest extends RouteRequestPayload {
  id: number;
  type: 'route';
}

export interface RouteProgressMessage {
  id: number;
  type: 'progress';
  message: string;
}

/** One maneuver of a route, formatted for the guidance list. */
export interface RouteInstruction {
  text: string;
  distanceKm: number;
  timeSec: number;
}

export interface RouteResultPayload {
  geometry: RouteGeometry;
  distanceKm: number;
  durationSec: number;
  mode: RouteMode;
  instructions: RouteInstruction[];
}

/** A resolved point the route can start or end at. */
export interface RouteEndpoint {
  name?: string;
  lat: number;
  lon: number;
}

/** The start the route form should use, before a name is geocoded. */
export type RouteStartChoice = { kind: 'name'; name: string } | { kind: 'point'; point: RouteEndpoint } | null;

export interface RouteResultMessage extends RouteResultPayload {
  id: number;
  type: 'result';
}

export interface RouteErrorMessage {
  id: number;
  type: 'error';
  error: string;
}

export type RouteWorkerResponse = RouteProgressMessage | RouteResultMessage | RouteErrorMessage;

export interface RoutePathRequest {
  start: LngLat;
  end: LngLat;
  costing: RouteMode;
}

/** The subset of a Valhalla response this client reads. */
interface ValhallaManeuver {
  instruction?: string;
  length?: number;
  time?: number;
}

interface ValhallaLeg {
  shape?: string;
  maneuvers?: ValhallaManeuver[];
}

interface ValhallaTrip {
  legs?: ValhallaLeg[];
  summary?: {
    length?: number;
    time?: number;
  };
}

/** Build the Valhalla `/route` request body for a start/end pair. */
export function buildValhallaRequest(request: RoutePathRequest): Record<string, unknown> {
  return {
    locations: [
      { lat: request.start[1], lon: request.start[0] },
      { lat: request.end[1], lon: request.end[0] },
    ],
    costing: request.costing,
    units: 'kilometers',
  };
}

/**
 * Decode a Valhalla polyline (precision 6 by default) to `[lng, lat]` pairs.
 */
export function decodePolyline6(encoded: string, precision = 1e6): LngLat[] {
  const coordinates: LngLat[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    const latResult = decodePolylineValue(encoded, index);
    index = latResult.next;
    const lngResult = decodePolylineValue(encoded, index);
    index = lngResult.next;
    lat += latResult.value;
    lng += lngResult.value;
    coordinates.push([lng / precision, lat / precision]);
  }

  return coordinates;
}

function decodePolylineValue(encoded: string, index: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let byte: number;

  do {
    if (index >= encoded.length) throw new Error('不正なポリライン文字列です');
    byte = encoded.charCodeAt(index++) - 63;
    result |= (byte & 0x1f) << shift;
    shift += 5;
  } while (byte >= 0x20);

  return { value: result & 1 ? ~(result >> 1) : result >> 1, next: index };
}

/**
 * Turn a Valhalla `/route` response into the worker's result payload.
 * Throws with a user-facing message for Valhalla error JSON or an empty trip.
 */
export function buildRouteResult(mode: RouteMode, response: unknown): RouteResultPayload {
  if (isRecord(response) && (response.error != null || typeof response.error_code === 'number')) {
    throw new Error(valhallaErrorMessage(response));
  }

  const trip = isRecord(response) && isRecord(response.trip) ? (response.trip as ValhallaTrip) : null;
  const legs = Array.isArray(trip?.legs) ? trip.legs : [];
  const coordinates: LngLat[] = [];

  for (const leg of legs) {
    if (typeof leg?.shape !== 'string' || leg.shape.length === 0) continue;
    const decoded = decodePolyline6(leg.shape);
    // Legs share the point between them; keep it once for a contiguous line.
    if (coordinates.length > 0) decoded.shift();
    coordinates.push(...decoded);
  }

  if (coordinates.length < 2) throw new Error('ルートが見つかりませんでした');

  const summary = isRecord(trip?.summary) ? trip.summary : {};
  const distanceKm = typeof summary.length === 'number' && Number.isFinite(summary.length) ? summary.length : 0;
  const durationSec = typeof summary.time === 'number' && Number.isFinite(summary.time) ? summary.time : 0;

  return {
    geometry: { type: 'LineString', coordinates },
    distanceKm,
    durationSec,
    mode,
    instructions: extractRouteInstructions(response),
  };
}

/**
 * Pull the first few maneuvers out of a Valhalla trip so the UI can show a
 * short guidance list. Accepts either the full `/route` response or the trip
 * object alone, and caps the result (six by default).
 */
export function extractRouteInstructions(response: unknown, limit = 6): RouteInstruction[] {
  const max = Math.min(50, Math.max(0, Math.floor(limit)));
  if (max === 0) return [];

  const trip = isRecord(response) && isRecord(response.trip) ? response.trip : response;
  const legs = isRecord(trip) && Array.isArray(trip.legs) ? trip.legs : [];
  const instructions: RouteInstruction[] = [];

  for (const leg of legs) {
    if (!isRecord(leg) || !Array.isArray(leg.maneuvers)) continue;
    for (const maneuver of leg.maneuvers) {
      if (!isRecord(maneuver)) continue;
      const text = typeof maneuver.instruction === 'string' ? maneuver.instruction.trim() : '';
      if (!text) continue;
      instructions.push({
        text,
        distanceKm: finiteNumber(maneuver.length),
        timeSec: finiteNumber(maneuver.time),
      });
      if (instructions.length >= max) return instructions;
    }
  }

  return instructions;
}

/** Short Japanese label for the place kind shown in search results. */
export function placeKindLabel(kind: string | null | undefined): string {
  switch (kind) {
    case 'station':
      return '駅';
    case 'landmark':
      return '名所';
    case 'city':
      return '都市';
    default:
      return '地点';
  }
}

/** Keep a selected place readable: never zoom in less than city-block level. */
export function searchResultZoom(currentZoom: number): number {
  const base = Number.isFinite(currentZoom) ? currentZoom : 14;
  return Math.max(base, 14);
}

/**
 * Decide how the route form starts when a search result becomes the
 * destination: a typed start field wins, then the current location, else the
 * caller should ask the user for a start.
 */
export function chooseRouteStart(
  startQuery: string,
  currentLocation: { lat: number; lon: number } | null,
): RouteStartChoice {
  const name = startQuery.trim();
  if (name) return { kind: 'name', name };
  if (currentLocation) {
    return { kind: 'point', point: { name: '現在地', lat: currentLocation.lat, lon: currentLocation.lon } };
  }
  return null;
}

/** A short Japanese message for a Valhalla error or a thrown worker error. */
export function valhallaErrorMessage(input: unknown): string {
  let code: number | undefined;
  let detail: string | undefined;

  if (input instanceof Error) {
    detail = input.message;
    const candidate = (input as { code?: unknown }).code;
    if (typeof candidate === 'number') code = candidate;
  } else if (isRecord(input)) {
    if (typeof input.error_code === 'number') code = input.error_code;
    if (typeof input.error === 'string') detail = input.error;
  }

  return describeValhallaError(code, detail);
}

export function routeErrorMessage(input: unknown): string {
  return valhallaErrorMessage(input);
}

function describeValhallaError(code: number | undefined, detail: string | undefined): string {
  switch (code) {
    case 171:
      return '出発地または目的地の近くに道路が見つかりませんでした。地点を調整してください。';
    case 442:
      return '経路が見つかりませんでした。移動手段を変えてお試しください。';
    case 446:
      return 'ルーティングデータのバージョンが一致しません。地図データを更新してください。';
    default:
      break;
  }
  if (detail) return `ルートを計算できませんでした（${detail}）`;
  return 'ルートを計算できませんでした';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
