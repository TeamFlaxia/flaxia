# Flaxia Maps & Weathers

Flaxia Maps & Weathers is the `/maps` page for Flaxia: a live map with on-device tile caching, point weather and client-side routing. It is built to run at $0 — map data comes from OpenStreetMap via OpenFreeMap, weather from MET Norway, routing runs in the browser from per-city packs with a global fallback over the live vector tiles, and the app's own endpoints run on Cloudflare free tiers and D1/KV. City Valhalla packs are published to R2 on demand; routing stays offline-capable and serverless.

## Architecture

- Client: MapLibre GL (`maplibre-gl`) in `src/components/MapsPage.ts`, lazily loaded as a separate chunk when the `/maps` route opens. Pan/zoom work anywhere on the planet; search and quick-jump buttons jump to a place.
- Style + tiles: The style URL comes from the server (`GET /api/maps/cities` → `MAPS_STYLE_URL`, default `https://tiles.openfreemap.org/styles/liberty`, freely usable for commercial projects per OpenFreeMap's licensing). The page rewrites tile requests to an on-device mode with `transformRequest` (`src/lib/maps/cache.ts` → `rewriteTileUrl`).
- Tile protocol (on-device cache): `transformRequest` rewrites `https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf` (and the legacy `/tiles/` path) to `flaxia-tiles://…`, and the `flaxia-tiles://` protocol (registered on the main thread **and** in the worker via `maplibre.importScriptInWorkers` → `src/lib/maps/protocol-worker.js`) intercepts it. The tile scheme is distinct from the native auth deep link (`flaxia://auth/callback`) so the two namespaces can never collide. Each tile fetch is a Cache Storage (name `flaxia-tiles-v1`) read, upgraded by an ETag/304 background revalidate (stale-while-revalidate), with LRU eviction by IndexedDB metadata (`flaxia-tiles-meta`): 200 MB cap, 7-day TTL policy. Background revalidation is bounded (at most 4 concurrent, 60s per-URL cooldown) so panning across cached tiles cannot saturate the radio/IDB. The worker file is standalone JavaScript (shipped as an asset, no imports) and duplicates the fetch/cache/eviction policy by hand; keep its cache name, origins, and limits in sync with `cache.ts`.
- History (gone): PMTiles/R2 self-hosting and the `downloadPack` PMTiles target are not active in the current build. PMTiles/Valhalla infra remains only as the endpoints listed below plus `scripts/build-maps-packs.mjs`.
- Geocoding: D1 table `maps_places`, seeded with Tokyo/Osaka/Nagoya and a set of stations/landmarks. Global import uses `scripts/import-global-gazetteer.mjs` (GeoNames `cities500`, CC-BY) — commands are spawn-arg (no shell), and invalid lat/lon rows are skipped. `GET /api/maps/geocode?q=` matches `%{q}%` over `name` and `name_norm` (case-insensitive); `%`, `_`, `\` in `q` are escaped so they are matched literally.
- Weather: `GET /api/maps/weather?lat=&lon=` proxies MET Norway Locationforecast 2.0 (`api.met.no`), free without a key. Coordinates are rounded to 0.01° and cached in KV (10 minutes). Response is the next 48 hourly points; the UI shows current temperature plus an hourly strip. `symbolCode` is translated to Japanese labels (`clear_day` → 「晴れ」 etc.) on the client.
- Routing: two client-side engines, both in the browser. Where a curated city publishes a Valhalla pack (`valhallaPublished` from `GET /api/maps/cities`), routing uses Valhalla 3.9.0 compiled to WebAssembly (`@adret-maps/valhalla-wasm`, exact-pinned): the dedicated module worker (`src/lib/maps/route-worker.ts`) range-reads `<city>/valhalla.tar` to build a tar index (`src/lib/maps/route-tiles.ts`), prefetches only the level 0–2 graph tiles intersecting the padded start/end bbox (0.05° padding, max 300 tiles; absent tiles are reported), loads them into a `MemoryTileSource`, and calls the engine. Everywhere else — and once as a fallback if a published pack fails — routing uses `omt-router` (AGPL-3.0, exact-pinned) over OpenFreeMap's live OpenMapTiles vector tiles: it builds a graph from the tiles around the endpoints and runs A*, with `costField: 'travelTime'`, `zoom: 14` (OpenFreeMap serves no z15), and a `maxAcceptableSnapDistanceM: 1000` endpoint snap. Modes are car (`auto` in the UI), pedestrian and bicycle. Polyline6 leg shapes from Valhalla and the omt coordinates are both drawn as a GeoJSON `LineString` (`route` source + `route-line` layer); the map fits the route bounds and the UI shows distance (km, haversine-summed for omt) and duration (minutes, omt `cost` in seconds). New requests and errors clear the line. Without a WebGL map the form reports an error text and no route.

## City packs

The R2/PMTiles/Valhalla pack endpoints and `scripts/build-maps-packs.mjs` produce self-hosted packs. The live basemap is OpenFreeMap; routing reads the published Valhalla pack for the selected city:

- `GET /api/maps/packs/:city/pmtiles` / `/valhalla` — read-only, no auth; `Access-Control-Allow-Origin: *`, immutable caching, HTTP Range via `parseRange`. Anything that looks like an unpublished city returns 404; city slugs must match `[a-z0-9][a-z0-9-]{1,63}`. The client downloads packs with a streaming `Cache.put` (no whole-file JS buffering) capped at 100 MB; routing instead range-reads tar entries on demand.

Build (run in CI, not on the edge):

    node scripts/build-maps-packs.mjs maps-packs
    node scripts/build-maps-packs.mjs --out maps-packs --city kyoto "135.5,34.8,135.95,35.2" 15

Publish:

    wrangler r2 object put flaxia-content/maps/<city>/map.pmtiles --file maps-packs/<city>/map.pmtiles
    wrangler r2 object put flaxia-content/maps/<city>/valhalla.tar --file maps-packs/<city>/valhalla.tar

`GET /api/maps/cities` reports the curated cities and world low-zoom status.

## Global gazetteer import

    node scripts/import-global-gazetteer.mjs
    D1_REMOTE=1 node scripts/import-global-gazetteer.mjs

This downloads GeoNames cities500 (about 185k cities worldwide) and loads them into `maps_places`. Run once, then refresh monthly.

## API

- `GET /api/maps/cities` — curated city manifest plus world low-zoom status and the style URL
- `GET /api/maps/geocode?q=` — city/station search, worldwide after gazetteer import
- `GET /api/maps/weather?lat=&lon=` — point weather from MET Norway, cached
- `GET /api/maps/packs/:city/pmtiles` — city map tiles (Range), any city slug
- `GET /api/maps/packs/:city/valhalla` — city routing tiles (Range), any city slug

All endpoints are rate-limited per IP and need no API key.

## Limits

- City-level geocoding only, no street addresses.
- No live traffic and no high-resolution weather raster.
- Routing quality differs by engine. Valhalla packs give maneuver instructions; the global omt-router fallback has no turn-by-turn guidance, only a line, distance and duration. omt quality is bounded by OpenMapTiles attributes and z14 resolution: long routes spanning many tiles are slower to build, and a route whose endpoints are more than 1 km from a routable road fails with a "snap" message. A Valhalla city pack built with an engine version other than 3.9.0 is rejected by the wasm engine and the route falls back to omt-router.
- The live vector tiles depend on OpenFreeMap availability; on-device cache limits tile staleness but does not replace a live source.
