<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: Svelte markup reads these
import type { GeoJSONSource, Map as MapLibreMap, Marker as MapLibreMarker } from 'maplibre-gl';
import { onMount } from 'svelte';
import { handleTileFetch, rewriteTileUrl, unwrapTileUrl } from '../maps/cache.js';
import { omtRouteWith } from '../maps/omt-route.js';
import { openRouteClient, type RouteClient } from '../maps/route-client.js';
import {
  chooseRouteStart,
  placeKindLabel,
  type RouteEndpoint,
  type RouteInstruction,
  type RouteMode,
  type RouteResultPayload,
  searchResultZoom,
} from '../maps/route-protocol.js';
import { updateMetaTags } from '../seo-meta.js';
import 'maplibre-gl/dist/maplibre-gl.css';
import '../../styles/redesign/maps.css';

interface City {
  id: string;
  name: string;
  nameEn: string;
  centerLat: number;
  centerLon: number;
  bbox: [number, number, number, number];
  zoom: number;
  pmtilesPublished: boolean;
  valhallaPublished: boolean;
}

interface WeatherPoint {
  time: string;
  temperature: number | null;
  humidity: number | null;
  windSpeed: number | null;
  windDirection: number | null;
  precipitation: number | null;
  symbol: string | null;
  cloudCover: number | null;
}

interface WeatherPayload {
  lat: number;
  lon: number;
  updatedAt: string;
  points: WeatherPoint[];
}

type WeatherState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: WeatherPayload };

interface StaticTile {
  key: string;
  src: string;
}

interface GeocodePlace {
  id?: string;
  name: string;
  lat: number;
  lon: number;
  kind?: string;
  cityId?: string;
}

const FALLBACK_CITIES: City[] = [
  {
    id: 'tokyo',
    name: '東京',
    nameEn: 'Tokyo',
    centerLat: 35.6762,
    centerLon: 139.6503,
    bbox: [139.25, 35.45, 139.95, 35.85],
    zoom: 13,
    pmtilesPublished: false,
    valhallaPublished: false,
  },
  {
    id: 'osaka',
    name: '大阪',
    nameEn: 'Osaka',
    centerLat: 34.6937,
    centerLon: 135.5023,
    bbox: [135.15, 34.45, 135.85, 34.85],
    zoom: 13,
    pmtilesPublished: false,
    valhallaPublished: false,
  },
  {
    id: 'nagoya',
    name: '名古屋',
    nameEn: 'Nagoya',
    centerLat: 35.1812,
    centerLon: 136.9064,
    bbox: [136.55, 35.0, 137.25, 35.35],
    zoom: 13,
    pmtilesPublished: false,
    valhallaPublished: false,
  },
];

let mapContainer: HTMLDivElement;
let cities: City[] = FALLBACK_CITIES;
let activeCity: City = FALLBACK_CITIES[0];
let lat = FALLBACK_CITIES[0].centerLat;
let lon = FALLBACK_CITIES[0].centerLon;
let zoom = FALLBACK_CITIES[0].zoom;
let located = false;
let currentLocation: { lat: number; lon: number } | null = null;
let currentHeading: number | null = null;
let destroyed = false;
let weatherAbort: AbortController | null = null;
let map: MapLibreMap | null = null;
let marker: MapLibreMarker | null = null;
let maplibre: typeof import('maplibre-gl') | null = null;
let protocolRegistered = false;
let styleUrl = 'https://tiles.openfreemap.org/styles/liberty';
let fallbackReason: 'unsupported' | 'error' | null = $state(null);
let tiles = $state<StaticTile[]>([]);
let weather = $state<WeatherState>({ status: 'loading' });
let cacheState = $state<'live' | 'hit' | 'miss' | 'offline'>('live');
let cacheLabel = $state('ライブ表示');
let routeStart = $state('東京駅');
let routeEnd = $state('新宿');
let routeMode = $state<RouteMode>('auto');
let routeStatus = $state('');
let routeSummary = $state('');
let routeInstructions = $state<RouteInstruction[]>([]);
let routeBusy = $state(false);
let routeClient: RouteClient | null = null;
let searchQuery = $state('');
let searchResults = $state<GeocodePlace[]>([]);
let searchActiveIndex = $state(-1);
let searchOpen = $state(false);
let searchBusy = $state(false);
let searchAbort: AbortController | null = null;
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let searchMarker: MapLibreMarker | null = null;

const fallbackNote = $derived(
  fallbackReason === 'unsupported'
    ? 'このブラウザではWebGLが無効のため、簡易地図を表示しています。'
    : '地図の読み込みに失敗したため、簡易地図を表示しています。',
);
const currentPoint = $derived(weather.status === 'ready' ? weather.data.points?.[0] : undefined);
const weatherTemp = $derived(currentPoint?.temperature != null ? `${Math.round(currentPoint.temperature)}°` : '--');
const weatherMeta = $derived.by(() => {
  if (!currentPoint) return '';
  const hum = currentPoint.humidity != null ? `湿度 ${Math.round(currentPoint.humidity)}%` : '';
  const wind = currentPoint.windSpeed != null ? `風速 ${currentPoint.windSpeed.toFixed(0)}m/s` : '';
  const cloud = currentPoint.cloudCover != null ? `雲量 ${Math.round(currentPoint.cloudCover)}%` : '';
  return [hum, wind, cloud].filter(Boolean).join(' / ');
});
const nextClearPoint = $derived.by(() => {
  if (weather.status !== 'ready') return undefined;
  return (weather.data.points ?? []).slice(1).find((point) => {
    const symbol = (point.symbol ?? '').toLowerCase();
    return symbol.startsWith('clearsky') || symbol.startsWith('fair');
  });
});
const nextClearText = $derived.by(() => {
  if (!nextClearPoint) return '';
  const time = new Date(nextClearPoint.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `次に晴れるのは ${time}（${symbolLabel(nextClearPoint.symbol)}）`;
});

function symbolLabel(symbol: string | null): string {
  if (!symbol) return '';
  const s = symbol.toLowerCase();
  if (s.startsWith('clearsky')) return '晴れ';
  if (s.startsWith('fair')) return '晴れ時々曇り';
  if (s.startsWith('partlycloudy')) return '晴れ時々曇り';
  if (s.startsWith('cloudy')) return '曇り';
  if (s.includes('fog')) return '霧';
  if (s.includes('thunder')) return '雷雨';
  if (s.includes('snow')) return '雪';
  if (s.includes('sleet')) return 'みぞれ';
  if (s.includes('rain')) return '雨';
  return symbol;
}

function showMapFallback(reason: 'unsupported' | 'error', detail?: unknown): void {
  fallbackReason = reason;
  renderStaticMap();
  if (detail) console.warn('Flaxia Maps fallback:', detail);
}

function renderStaticMap(): void {
  const z = Math.max(2, Math.min(14, Math.round(zoom || 12)));
  const n = 2 ** z;
  const latRad = (lat * Math.PI) / 180;
  const x = ((lon + 180) / 360) * n;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const centerX = Math.floor(x);
  const centerY = Math.floor(y);
  const next: StaticTile[] = [];

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const tileX = (((centerX + dx) % n) + n) % n;
      const tileY = Math.max(0, Math.min(n - 1, centerY + dy));
      next.push({
        key: `${z}/${tileX}/${tileY}`,
        src: `https://tile.openstreetmap.org/${z}/${tileX}/${tileY}.png`,
      });
    }
  }

  tiles = next;
}

function updateCacheIndicator(kind: 'hit' | 'miss' | 'offline'): void {
  cacheState = kind;
  cacheLabel = kind === 'hit' ? 'キャッシュから表示' : kind === 'miss' ? '取得中…' : 'オフライン表示';
}

function centerOnMap(nextLat: number, nextLon: number, nextZoom: number): void {
  lat = nextLat;
  lon = nextLon;
  zoom = nextZoom;
  if (map) {
    map.flyTo({ center: [lon, lat], zoom, essential: true });
  } else if (fallbackReason) {
    renderStaticMap();
  }
}

function locationMarkerElement(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'maps-location-marker';
  el.innerHTML =
    '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M12 2 L20 20 L12 15 L4 20 Z" fill="#2563eb" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>' +
    '</svg>';
  const heading = currentHeading ?? 0;
  el.style.transform = `rotate(${heading}deg)`;
  return el;
}

function placeMarker(nextLat: number, nextLon: number): void {
  if (!map || !maplibre) return;
  marker?.remove();
  marker = new maplibre.Marker({ element: locationMarkerElement(), anchor: 'center' })
    .setLngLat([nextLon, nextLat])
    .addTo(map);
}

function searchMarkerElement(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'maps-search-marker';
  el.innerHTML =
    '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z" fill="var(--primary)" stroke="var(--bg-primary)" stroke-width="1.5"/>' +
    '<circle cx="12" cy="10" r="2.5" fill="var(--bg-primary)"/>' +
    '</svg>';
  return el;
}

function placeSearchMarker(nextLat: number, nextLon: number): void {
  if (!map || !maplibre) return;
  searchMarker?.remove();
  searchMarker = new maplibre.Marker({ element: searchMarkerElement(), anchor: 'bottom' })
    .setLngLat([nextLon, nextLat])
    .addTo(map);
}

async function initMap(): Promise<void> {
  const container = mapContainer;
  if (!container) return;
  const probe = document.createElement('canvas');
  const probeGl = probe.getContext('webgl2');
  if (!probeGl) {
    showMapFallback('unsupported');
    return;
  }
  probeGl.getExtension('WEBGL_lose_context')?.loseContext();
  try {
    const lib = await import('maplibre-gl');
    if (destroyed) return;
    maplibre = lib;
    lib.setWorkerUrl('/maplibre-worker.js');
    if (destroyed) return;
    lib.addProtocol('flaxia-tiles', async (params, abortController) => {
      const url = unwrapTileUrl(params.url);
      if (!url) throw new Error('Unsupported tile URL');
      const data = await handleTileFetch(url, abortController.signal, (kind) => updateCacheIndicator(kind));
      return { data };
    });
    protocolRegistered = true;
    const instance = new lib.Map({
      container,
      style: styleUrl,
      center: [lon, lat],
      zoom,
      attributionControl: { compact: true },
      maxTileCacheZoomLevels: 3,
      // Route vector-tile requests through the on-device cache protocol.
      transformRequest: (url) => {
        const rewritten = rewriteTileUrl(url);
        return rewritten ? { url: rewritten } : undefined;
      },
    });
    map = instance;
    if (located && currentLocation) {
      placeMarker(currentLocation.lat, currentLocation.lon);
    }
    instance.addControl(new lib.NavigationControl({}), 'bottom-right');
    instance.addControl(new lib.ScaleControl(), 'bottom-left');
    instance.on('moveend', () => {
      if (!map || destroyed) return;
      const center = map.getCenter();
      lat = center.lat;
      lon = center.lng;
      zoom = Math.round(map.getZoom());
      void loadWeather();
    });
    let mapLoaded = false;
    instance.once('load', () => {
      mapLoaded = true;
    });
    instance.on('error', (event: { error?: unknown }) => {
      const message = String((event.error as { message?: string })?.message ?? '');
      if (!mapLoaded || message.includes('WebGL') || message.includes('GPU') || message.includes('Worker failed')) {
        showMapFallback(message.includes('WebGL') || message.includes('GPU') ? 'unsupported' : 'error', event.error);
      }
    });
  } catch (error) {
    if (!destroyed) showMapFallback('error', error);
  }
}

async function loadCities(): Promise<void> {
  try {
    const res = await fetch('/api/maps/cities', { credentials: 'include' });
    if (!res.ok || destroyed) return;
    const data = (await res.json()) as { cities: City[]; style?: string };
    if (destroyed) return;
    if (data.style) {
      styleUrl = data.style;
      map?.setStyle(styleUrl);
    }
    if (Array.isArray(data.cities) && data.cities.length > 0) {
      cities = data.cities;
      if (!located) {
        const existing = cities.find((city) => city.id === activeCity.id);
        if (existing) {
          activeCity = existing;
          centerOnMap(existing.centerLat, existing.centerLon, existing.zoom);
        }
      }
    }
  } catch {
    // Fallback to static cities
  }
  void loadWeather();
}

async function locateMe(): Promise<void> {
  let pos: { lat: number; lon: number } | null = null;
  if (navigator.geolocation) {
    pos = await new Promise<{ lat: number; lon: number } | null>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          currentHeading =
            typeof position.coords.heading === 'number' && Number.isFinite(position.coords.heading)
              ? position.coords.heading
              : null;
          resolve({ lat: position.coords.latitude, lon: position.coords.longitude });
        },
        () => resolve(null),
        { timeout: 8000, maximumAge: 300000 },
      );
    });
  }
  if (!pos) {
    try {
      const res = await fetch('https://ipapi.co/json/', { signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        const data = (await res.json()) as { latitude?: number; longitude?: number };
        if (typeof data.latitude === 'number' && typeof data.longitude === 'number') {
          pos = { lat: data.latitude, lon: data.longitude };
        }
      }
    } catch {
      // ignore
    }
  }
  if (!pos || destroyed) return;
  lat = pos.lat;
  lon = pos.lon;
  zoom = 13;
  located = true;
  currentLocation = pos;
  centerOnMap(pos.lat, pos.lon, 13);
  placeMarker(pos.lat, pos.lon);
  void loadWeather();
}

async function loadWeather(): Promise<void> {
  weatherAbort?.abort();
  const controller = new AbortController();
  weatherAbort = controller;
  weather = { status: 'loading' };

  try {
    const res = await fetch(`/api/maps/weather?lat=${lat}&lon=${lon}`, {
      credentials: 'include',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error('weather unavailable');
    const data = (await res.json()) as WeatherPayload;
    if (destroyed) return;
    weather = { status: 'ready', data };
  } catch (error) {
    if ((error as { name?: string }).name === 'AbortError') return;
    if (destroyed) return;
    weather = { status: 'error' };
  }
}

function modeLabel(mode: RouteMode): string {
  if (mode === 'pedestrian') return '徒歩';
  if (mode === 'bicycle') return '自転車';
  return '自動車';
}

function formatInstructionMeta(step: RouteInstruction): string {
  const distance =
    step.distanceKm > 0
      ? step.distanceKm < 1
        ? `${Math.round(step.distanceKm * 1000)} m`
        : `${step.distanceKm.toFixed(1)} km`
      : '';
  const time =
    step.timeSec > 0
      ? step.timeSec >= 60
        ? `${Math.round(step.timeSec / 60)} 分`
        : `${Math.round(step.timeSec)} 秒`
      : '';
  return [distance, time].filter(Boolean).join('・');
}

async function geocodePlace(query: string): Promise<GeocodePlace | null> {
  const res = await fetch(`/api/maps/geocode?q=${encodeURIComponent(query)}`, { credentials: 'include' });
  if (!res.ok) return null;
  const data = (await res.json()) as { places?: GeocodePlace[] };
  return data.places?.[0] ?? null;
}

function onSearchInput(event: Event): void {
  const target = event.currentTarget as HTMLInputElement;
  searchQuery = target.value;
  scheduleSearch();
}

function scheduleSearch(): void {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = null;
  // Abort the previous keystroke's request now, not when the debounce fires,
  // so a slow response cannot repaint stale results in the meantime.
  searchAbort?.abort();
  searchAbort = null;
  searchBusy = false;
  const query = searchQuery.trim();
  if (!query) {
    searchResults = [];
    searchActiveIndex = -1;
    searchOpen = false;
    return;
  }
  searchTimer = setTimeout(() => {
    searchTimer = null;
    void runSearch(query);
  }, 250);
}

async function runSearch(query: string): Promise<void> {
  searchAbort?.abort();
  const controller = new AbortController();
  searchAbort = controller;
  searchBusy = true;
  try {
    const res = await fetch(`/api/maps/geocode?q=${encodeURIComponent(query)}`, {
      credentials: 'include',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error('geocode unavailable');
    const data = (await res.json()) as { places?: GeocodePlace[] };
    if (destroyed || controller.signal.aborted) return;
    searchResults = (data.places ?? []).slice(0, 8);
    searchActiveIndex = searchResults.length > 0 ? 0 : -1;
    searchOpen = searchResults.length > 0;
  } catch (error) {
    if ((error as { name?: string }).name === 'AbortError') return;
    if (destroyed || controller.signal.aborted) return;
    searchResults = [];
    searchActiveIndex = -1;
    searchOpen = false;
  } finally {
    if (!controller.signal.aborted && !destroyed) searchBusy = false;
  }
}

function closeSearch(clear: boolean): void {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  searchAbort?.abort();
  searchAbort = null;
  searchOpen = false;
  searchResults = [];
  searchActiveIndex = -1;
  searchBusy = false;
  if (clear) searchQuery = '';
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    if (searchResults.length === 0) return;
    event.preventDefault();
    searchOpen = true;
    searchActiveIndex = (searchActiveIndex + 1) % searchResults.length;
    return;
  }
  if (event.key === 'ArrowUp') {
    if (searchResults.length === 0) return;
    event.preventDefault();
    searchOpen = true;
    searchActiveIndex = (searchActiveIndex - 1 + searchResults.length) % searchResults.length;
    return;
  }
  if (event.key === 'Enter') {
    if (searchResults.length === 0) return;
    const index = searchActiveIndex >= 0 && searchActiveIndex < searchResults.length ? searchActiveIndex : 0;
    const place = searchResults[index];
    if (place) {
      event.preventDefault();
      selectSearchResult(place);
    }
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    closeSearch(true);
  }
}

function selectSearchResult(place: GeocodePlace): void {
  closeSearch(false);
  searchQuery = place.name;
  routeEnd = place.name;

  const targetZoom = searchResultZoom(map?.getZoom() ?? zoom);
  lat = place.lat;
  lon = place.lon;
  zoom = Math.round(targetZoom);
  if (map) {
    map.flyTo({ center: [place.lon, place.lat], zoom: targetZoom, essential: true });
  } else if (fallbackReason) {
    renderStaticMap();
  }
  placeSearchMarker(place.lat, place.lon);
  void routeToSearchPlace(place);
}

async function routeToSearchPlace(place: GeocodePlace): Promise<void> {
  const destination: RouteEndpoint = { name: place.name, lat: place.lat, lon: place.lon };
  const choice = chooseRouteStart(routeStart, currentLocation);
  if (!choice) {
    routeStatus = '出発地を入力するか現在地を取得してください';
    return;
  }
  const start: RouteEndpoint | string = choice.kind === 'name' ? choice.name : choice.point;
  await executeRoute(start, destination);
}

function cityForPoint(pointLat: number, pointLon: number): City {
  const containing = cities.find(
    (city) =>
      pointLon >= city.bbox[0] && pointLon <= city.bbox[2] && pointLat >= city.bbox[1] && pointLat <= city.bbox[3],
  );
  return containing ?? cities.find((city) => city.id === activeCity.id) ?? activeCity;
}

function routeLineColor(): string | null {
  if (typeof getComputedStyle === 'function') {
    const value = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
    if (value) return value;
  }
  // No design token available (e.g. tests): let MapLibre use its default colour
  // instead of introducing a raw colour literal.
  return null;
}

function routeFeature(result: RouteResultPayload): GeoJSON.Feature<GeoJSON.LineString> {
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: result.geometry.coordinates },
  };
}

function clearRouteLine(): void {
  routeSummary = '';
  routeInstructions = [];
  if (!map) return;
  try {
    if (map.getLayer('route-line')) map.removeLayer('route-line');
    if (map.getSource('route')) map.removeSource('route');
  } catch {
    // The style may have been replaced before the route layer was added.
  }
}

// The destination is set by the search selection, so the route panel only
// offers a way to drop it again instead of a second search input.
function clearDestination(): void {
  routeEnd = '';
  routeStatus = '';
  clearRouteLine();
}

function drawRoute(result: RouteResultPayload): void {
  if (!map || !maplibre) return;
  const feature = routeFeature(result);
  const source = map.getSource('route') as GeoJSONSource | undefined;
  if (source) {
    source.setData(feature);
  } else {
    map.addSource('route', { type: 'geojson', data: feature });
    const color = routeLineColor();
    map.addLayer({
      id: 'route-line',
      type: 'line',
      source: 'route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { ...(color ? { 'line-color': color } : {}), 'line-width': 5, 'line-opacity': 0.9 },
    });
  }

  const bounds = new maplibre.LngLatBounds();
  for (const coordinate of result.geometry.coordinates) bounds.extend(coordinate);
  map.fitBounds(bounds, { padding: 48, maxZoom: 15 });
}

async function resolveRouteEndpoint(input: RouteEndpoint | string): Promise<RouteEndpoint | null> {
  if (typeof input !== 'string') return input;
  const place = await geocodePlace(input);
  return place ? { name: place.name, lat: place.lat, lon: place.lon } : null;
}

// Global fallback: omt-router over OpenFreeMap vector tiles. Used for cities
// without a published Valhalla pack, and once if the packed engine fails.
async function routeWithOmt(startPlace: RouteEndpoint, endPlace: RouteEndpoint): Promise<RouteResultPayload> {
  const result = await omtRouteWith({
    start: [startPlace.lon, startPlace.lat],
    end: [endPlace.lon, endPlace.lat],
    mode: routeMode,
    onProgress: (message) => {
      if (!destroyed) routeStatus = message;
    },
  });
  return {
    geometry: result.geometry,
    distanceKm: result.distanceKm,
    durationSec: result.durationSec,
    mode: result.mode,
    // omt-router has no turn-by-turn maneuvers.
    instructions: [],
  };
}

async function executeRoute(startInput: RouteEndpoint | string, endInput: RouteEndpoint | string): Promise<void> {
  if (routeBusy) return;
  if (!map) {
    routeStatus = '地図を読み込めていないためルートを表示できません';
    return;
  }

  routeBusy = true;
  clearRouteLine();
  const needsGeocode = typeof startInput === 'string' || typeof endInput === 'string';
  routeStatus = needsGeocode ? '地点を検索しています…' : 'ルートを計算しています…';

  try {
    const [startPlace, endPlace] = await Promise.all([
      resolveRouteEndpoint(startInput),
      resolveRouteEndpoint(endInput),
    ]);
    if (destroyed) return;
    if (!startPlace || !endPlace) {
      routeStatus = '地点が見つかりませんでした';
      return;
    }

    const city = cityForPoint((startPlace.lat + endPlace.lat) / 2, (startPlace.lon + endPlace.lon) / 2);
    activeCity = city;

    let result: RouteResultPayload;
    let usedFallbackEngine = false;
    if (city.valhallaPublished) {
      try {
        routeClient ??= openRouteClient();
        result = await routeClient.route(
          {
            packUrl: `/api/maps/packs/${city.id}/valhalla`,
            start: [startPlace.lon, startPlace.lat],
            end: [endPlace.lon, endPlace.lat],
            costing: routeMode,
          },
          (message) => {
            if (!destroyed) routeStatus = message;
          },
        );
      } catch {
        if (destroyed) return;
        // A published pack can still fail (version mismatch, missing tiles).
        // The global engine over the live vector tiles gets one more chance.
        result = await routeWithOmt(startPlace, endPlace);
        usedFallbackEngine = true;
      }
    } else {
      result = await routeWithOmt(startPlace, endPlace);
    }
    if (destroyed) return;

    drawRoute(result);
    routeStatus = usedFallbackEngine ? '代替エンジンで計算しました' : '';
    routeInstructions = result.instructions ?? [];
    const minutes = Math.max(1, Math.round(result.durationSec / 60));
    routeSummary = `距離 ${result.distanceKm.toFixed(1)} km・所要時間 約 ${minutes} 分（${modeLabel(result.mode)}）`;
  } catch (error) {
    if (destroyed) return;
    clearRouteLine();
    routeStatus = error instanceof Error ? error.message : 'ルートを計算できませんでした';
  } finally {
    if (!destroyed) routeBusy = false;
  }
}

async function submitRoute(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (routeBusy) return;

  const startQuery = routeStart.trim();
  const endQuery = routeEnd.trim();
  if (!startQuery || !endQuery) {
    routeStatus = '出発地と目的地を入力してください';
    return;
  }

  await executeRoute(startQuery, endQuery);
}

onMount(() => {
  updateMetaTags({
    title: 'Flaxia Maps & Weathers',
    description: 'Flaxia Maps & Weathers',
    url: 'https://flaxia.app/maps',
  });
  void initMap();
  void loadCities();
  void locateMe();

  return () => {
    destroyed = true;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    searchAbort?.abort();
    searchAbort = null;
    weatherAbort?.abort();
    routeClient?.dispose();
    routeClient = null;
    if (maplibre && protocolRegistered) {
      try {
        maplibre.removeProtocol('flaxia-tiles');
      } catch {
        // already removed
      }
      protocolRegistered = false;
    }
    map?.remove();
    map = null;
    marker = null;
    searchMarker = null;
    maplibre = null;
  };
});
</script>

<div class="maps-page">
  <div class="maps-viewport maps-viewport--libre" data-testid="maps-viewport">
    <div class="maps-libre-container" bind:this={mapContainer} data-testid="maps-libre-container"></div>
    <div class="maps-libre-fallback" hidden={fallbackReason === null} data-testid="maps-libre-fallback">
      <div class="maps-static-tiles" data-testid="maps-static-tiles">
        {#each tiles as tile (tile.key)}
          <img alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" src={tile.src} />
        {/each}
      </div>
      <span class="maps-static-marker" aria-hidden="true"></span>
      <p class="maps-static-note">{fallbackNote}</p>
    </div>
    <div class="maps-control-stack" data-testid="maps-control-stack">
      <div class="maps-place-search" data-testid="maps-place-search">
        <div class="maps-place-search-card">
          <span class="maps-place-search-icon" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="2"></circle>
              <path d="m16.5 16.5 4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>
            </svg>
          </span>
          <input
            class="maps-place-search-input"
            type="search"
            value={searchQuery}
            oninput={onSearchInput}
            onkeydown={onSearchKeydown}
            placeholder="場所を検索"
            aria-label="場所を検索"
            autocomplete="off"
            data-testid="maps-place-search-input"
          />
          {#if searchQuery}
            <button
              class="maps-place-search-clear"
              type="button"
              aria-label="検索をクリア"
              onclick={() => closeSearch(true)}
            >
              ×
            </button>
          {/if}
        </div>
        {#if searchOpen}
          <div class="maps-place-search-results" data-testid="maps-place-search-results">
            {#each searchResults as place, index (place.id ?? `${place.name}-${place.lat}-${place.lon}`)}
              <button
                class="maps-place-result"
                class:maps-place-result--active={index === searchActiveIndex}
                type="button"
                onclick={() => selectSearchResult(place)}
                onmouseenter={() => (searchActiveIndex = index)}
              >
                <span class="maps-place-result-name">{place.name}</span>
                <span class="maps-place-result-kind">{placeKindLabel(place.kind)}</span>
              </button>
            {/each}
          </div>
        {:else if searchBusy}
          <div class="maps-place-search-results">
            <p class="maps-place-search-empty">検索中…</p>
          </div>
        {/if}
      </div>
      <div
        class="maps-cache-indicator"
        data-testid="maps-cache-indicator"
        data-state={cacheState === 'live' ? undefined : cacheState}
      >
        {cacheLabel}
      </div>
      <form class="maps-route-panel" data-testid="maps-route-panel" onsubmit={submitRoute}>
        <h2 class="maps-panel-title">ルート検索</h2>
        <div class="maps-route-row">
          <label for="maps-route-start">出発</label>
          <input
            id="maps-route-start"
            class="maps-route-input"
            bind:value={routeStart}
            placeholder="例: 東京駅"
            autocomplete="off"
          />
        </div>
        <div class="maps-route-row">
          <span class="maps-route-label">到着</span>
          {#if routeEnd}
            <div class="maps-route-destination" data-testid="maps-route-destination">
              <span class="maps-route-destination-name" title={routeEnd}>{routeEnd}</span>
              <button
                class="maps-route-destination-clear"
                type="button"
                aria-label="目的地をクリア"
                onclick={clearDestination}
              >
                ×
              </button>
            </div>
          {:else}
            <span class="maps-route-destination-empty">場所を検索して目的地を選択</span>
          {/if}
        </div>
        <div class="maps-route-row">
          <label for="maps-route-mode">移動手段</label>
          <select id="maps-route-mode" class="maps-route-mode" bind:value={routeMode}>
            <option value="auto">自動車</option>
            <option value="pedestrian">徒歩</option>
            <option value="bicycle">自転車</option>
          </select>
        </div>
        <div class="maps-cache-actions">
          <button class="maps-btn" type="submit" disabled={routeBusy}>
            {routeBusy ? '計算中…' : 'ルートを検索'}
          </button>
          <button class="maps-btn maps-btn--ghost" type="button" onclick={clearRouteLine}>クリア</button>
        </div>
        {#if routeStatus}
          <p class="maps-pack-status" data-testid="maps-route-status">{routeStatus}</p>
        {/if}
        {#if routeSummary}
          <p class="maps-pack-status" data-testid="maps-route-summary">{routeSummary}</p>
        {/if}
        {#if routeInstructions.length > 0}
          <ol class="maps-route-instructions" data-testid="maps-route-instructions">
            {#each routeInstructions as step, index (index)}
              <li class="maps-route-step">
                <span class="maps-route-step-text">{step.text}</span>
                {#if formatInstructionMeta(step)}
                  <span class="maps-route-step-meta">{formatInstructionMeta(step)}</span>
                {/if}
              </li>
            {/each}
          </ol>
        {/if}
      </form>
    </div>
    <div class="maps-weather-overlay" data-testid="maps-weather-overlay">
      {#if weather.status === 'loading'}
        …
      {:else if weather.status === 'error'}
        天気を取得できませんでした
      {:else}
        <span class="maps-weather-temp">{weatherTemp}</span>
        <span class="maps-weather-symbol">{symbolLabel(currentPoint?.symbol ?? null)}</span>
        <div class="maps-note">{weatherMeta}</div>
        {#if nextClearPoint}
          <div class="maps-note">{nextClearText}</div>
        {/if}
      {/if}
    </div>
    <div class="maps-attribution">
      © OpenFreeMap © OpenMapTiles Data from OpenStreetMap / © MET Norway / © GeoNames
    </div>
  </div>
</div>
