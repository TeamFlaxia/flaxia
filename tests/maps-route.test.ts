import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildRouteResult,
  buildValhallaRequest,
  chooseRouteStart,
  decodePolyline6,
  extractRouteInstructions,
  placeKindLabel,
  routeErrorMessage,
  searchResultZoom,
} from '../src/lib/maps/route-protocol.ts';
import {
  fetchRouteTiles,
  normalizeTarPath,
  paddedRouteBounds,
  parseTarIndexFromRanges,
  tilesForBounds,
} from '../src/lib/maps/route-tiles.ts';

interface TarFixture {
  name: string;
  data?: Uint8Array;
  type?: string;
  prefix?: string;
}

function writeAscii(target: Uint8Array, offset: number, value: string): void {
  const bytes = new TextEncoder().encode(value);
  target.set(bytes.subarray(0, target.byteLength - offset), offset);
}

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, '0')}\0`;
}

function tarHeader(fixture: TarFixture): Uint8Array {
  const block = new Uint8Array(512);
  writeAscii(block, 0, fixture.name);
  writeAscii(block, 100, octal(0o644, 8));
  writeAscii(block, 108, octal(0, 8));
  writeAscii(block, 116, octal(0, 8));
  writeAscii(block, 124, octal(fixture.data?.byteLength ?? 0, 12));
  writeAscii(block, 136, octal(0, 12));
  block[156] = (fixture.type ?? '0').charCodeAt(0);
  writeAscii(block, 257, 'ustar\0');
  writeAscii(block, 263, '00');
  if (fixture.prefix) writeAscii(block, 345, fixture.prefix);
  return block;
}

function buildTar(fixtures: TarFixture[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const fixture of fixtures) {
    parts.push(tarHeader(fixture));
    const data = fixture.data ?? new Uint8Array(0);
    if (data.byteLength > 0) {
      parts.push(data);
      const padding = (512 - (data.byteLength % 512)) % 512;
      if (padding > 0) parts.push(new Uint8Array(padding));
    }
  }
  parts.push(new Uint8Array(1024));

  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const tar = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    tar.set(part, offset);
    offset += part.byteLength;
  }
  return tar;
}

function fakeRangeReader(buffer: Uint8Array): {
  fetchRange: (start: number, end: number) => Promise<Uint8Array>;
  calls: Array<[number, number]>;
} {
  const calls: Array<[number, number]> = [];
  return {
    calls,
    async fetchRange(start, end) {
      calls.push([start, end]);
      return buffer.subarray(start, Math.min(end + 1, buffer.byteLength));
    },
  };
}

function paxRecord(path: string): Uint8Array {
  const body = `path=${path}\n`;
  let length = body.length + 2;
  for (;;) {
    const record = `${length} ${body}`;
    if (record.length === length) return new TextEncoder().encode(record);
    length = record.length;
  }
}

function assertClose(actual: number, expected: number, label: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} != ${expected}`);
}

describe('tar index parsing', () => {
  it('indexes regular tiles, handles ustar prefix and normalizes names', async () => {
    const tile = new TextEncoder().encode('tile');
    const tar = buildTar([
      { name: 'index.bin', data: new Uint8Array([1, 2]) },
      { name: '2/000/781/229.gph', data: tile, prefix: 'valhalla_tiles' },
      { name: './valhalla_tiles/2/000/781/230.gph', data: new Uint8Array([9]) },
      { name: 'valhalla_tiles/2/000/781', type: '5' },
    ]);
    const { fetchRange, calls } = fakeRangeReader(tar);

    const index = await parseTarIndexFromRanges('https://example.test/valhalla.tar', fetchRange);

    assert.equal(index.totalSize, tar.byteLength);
    assert.equal(index.entries.size, 2);
    const entry = index.entries.get('2/000/781/229.gph');
    assert.ok(entry);
    assert.equal(entry.size, tile.byteLength);
    assert.equal(entry.offset, 1536);
    assert.equal(index.entries.has('index.bin'), false);
    assert.equal(index.entries.has('2/000/781/230.gph'), true);
    assert.ok(calls.length >= 1);
  });

  it('applies PAX path records to the following entry', async () => {
    const tar = buildTar([
      { name: 'PaxHeader', type: 'x', data: paxRecord('valhalla_tiles/2/000/781/231.gph') },
      { name: 'ignored.gph', data: new Uint8Array([7]) },
    ]);
    const { fetchRange } = fakeRangeReader(tar);

    const index = await parseTarIndexFromRanges('https://example.test/valhalla.tar', fetchRange);

    assert.equal(index.entries.has('2/000/781/231.gph'), true);
    assert.equal(index.entries.has('ignored.gph'), false);
  });

  it('normalizes ./ and valhalla_tiles/ prefixes', () => {
    assert.equal(normalizeTarPath('./valhalla_tiles/2/000/781/229.gph'), '2/000/781/229.gph');
    assert.equal(normalizeTarPath('valhalla_tiles/2/000/781/229.gph'), '2/000/781/229.gph');
  });
});

describe('route tile bounds', () => {
  it('pads the start/end bbox and clamps at the poles', () => {
    const bounds = paddedRouteBounds([139.7, 35.68], [139.75, 35.7]);
    assertClose(bounds.west, 139.65, 'west');
    assertClose(bounds.south, 35.63, 'south');
    assertClose(bounds.east, 139.8, 'east');
    assertClose(bounds.north, 35.75, 'north');

    const polar = paddedRouteBounds([0, 89.99], [0.01, 89.99]);
    assert.equal(polar.north, 90);
  });

  it('deduplicates repeated tile levels', () => {
    const bounds = paddedRouteBounds([139.7, 35.68], [139.75, 35.7]);
    const once = tilesForBounds(bounds, [2]);
    const twice = tilesForBounds(bounds, [2, 2]);
    assert.deepEqual(twice, once);
    assert.equal(new Set(once.map((tile) => tile.path)).size, once.length);
  });

  it('fetches only the tiles present in the tar index', async () => {
    const bounds = paddedRouteBounds([139.7, 35.68], [139.72, 35.69]);
    const paths = tilesForBounds(bounds, [2]).map((tile) => tile.path);
    const tar = buildTar(paths.map((path, index) => ({ name: path, data: new Uint8Array([index + 1, 2, 3]) })));
    const { fetchRange, calls } = fakeRangeReader(tar);

    const result = await fetchRouteTiles('https://example.test/valhalla.tar', bounds, {
      levels: [2],
      fetchRange,
    });

    assert.equal(result.tileSource.size, paths.length);
    assert.deepEqual(result.missing, []);
    assert.equal(result.bytes, paths.length * 3);
    assert.ok(calls.length >= 1);
  });

  it('rejects a bbox that needs too many tiles', async () => {
    const bounds = { west: 139, south: 35, east: 140, north: 36 };
    await assert.rejects(
      fetchRouteTiles('https://example.test/valhalla.tar', bounds, { maxTiles: 1 }),
      /より短いルート/,
    );
  });
});

describe('polyline6 decoding', () => {
  it('decodes a known encoded string to lng/lat pairs', () => {
    const decoded = decodePolyline6('oao`cAwnqjiGowH_ccFfki@naaC');
    assert.deepEqual(decoded, [
      [139.6503, 35.6762],
      [139.7671, 35.6812],
      [139.7005, 35.6595],
    ]);
  });
});

describe('worker protocol', () => {
  it('builds the Valhalla request in lng/lat order', () => {
    const request = buildValhallaRequest({
      start: [139.6503, 35.6762],
      end: [139.7671, 35.6812],
      costing: 'pedestrian',
    });
    assert.deepEqual(request, {
      locations: [
        { lat: 35.6762, lon: 139.6503 },
        { lat: 35.6812, lon: 139.7671 },
      ],
      costing: 'pedestrian',
      units: 'kilometers',
    });
  });

  it('builds the result message payload from a trip', () => {
    const result = buildRouteResult('bicycle', {
      trip: {
        summary: { length: 2.5, time: 900 },
        legs: [{ shape: 'oao`cAwnqjiGowH_ccFfki@naaC' }],
      },
    });

    assert.equal(result.mode, 'bicycle');
    assert.equal(result.distanceKm, 2.5);
    assert.equal(result.durationSec, 900);
    assert.equal(result.geometry.type, 'LineString');
    assert.deepEqual(result.geometry.coordinates, [
      [139.6503, 35.6762],
      [139.7671, 35.6812],
      [139.7005, 35.6595],
    ]);
  });

  it('turns Valhalla error JSON into a readable message', () => {
    assert.match(routeErrorMessage({ error: 'No path could be found', error_code: 442 }), /経路/);
    assert.throws(() => buildRouteResult('auto', { error: 'No path could be found', error_code: 442 }), /経路/);
  });

  it('carries maneuver instructions through buildRouteResult', () => {
    const result = buildRouteResult('auto', {
      trip: {
        summary: { length: 1.2, time: 420 },
        legs: [
          {
            shape: 'oao`cAwnqjiGowH_ccFfki@naaC',
            maneuvers: [
              { instruction: '北へ進む', length: 0.4, time: 120 },
              { instruction: '右折して駅前通りへ', length: 0.8, time: 300 },
              { instruction: '', length: 0.1, time: 10 },
            ],
          },
        ],
      },
    });

    assert.deepEqual(result.instructions, [
      { text: '北へ進む', distanceKm: 0.4, timeSec: 120 },
      { text: '右折して駅前通りへ', distanceKm: 0.8, timeSec: 300 },
    ]);
  });
});

describe('route instructions', () => {
  it('extracts maneuvers from every leg and caps the list', () => {
    const maneuvers = Array.from({ length: 8 }, (_, index) => ({
      instruction: `ステップ${index + 1}`,
      length: 0.25,
      time: 30,
    }));
    const trip = { legs: [{ maneuvers: maneuvers.slice(0, 3) }, { maneuvers: maneuvers.slice(3) }] };

    const instructions = extractRouteInstructions({ trip });
    assert.equal(instructions.length, 6);
    assert.deepEqual(instructions[0], { text: 'ステップ1', distanceKm: 0.25, timeSec: 30 });
    assert.equal(instructions[5]?.text, 'ステップ6');

    assert.deepEqual(extractRouteInstructions({ trip }, 2), [
      { text: 'ステップ1', distanceKm: 0.25, timeSec: 30 },
      { text: 'ステップ2', distanceKm: 0.25, timeSec: 30 },
    ]);
    assert.deepEqual(extractRouteInstructions({ trip }, 0), []);
  });

  it('accepts a bare trip and defaults missing metrics to zero', () => {
    const instructions = extractRouteInstructions({
      legs: [{ maneuvers: [{ instruction: '  目的地に到着  ' }, null, { instruction: '直進', time: 45 }] }],
    });

    assert.deepEqual(instructions, [
      { text: '目的地に到着', distanceKm: 0, timeSec: 0 },
      { text: '直進', distanceKm: 0, timeSec: 45 },
    ]);
  });
});

describe('place search helpers', () => {
  it('gives Japanese labels for known place kinds', () => {
    assert.equal(placeKindLabel('station'), '駅');
    assert.equal(placeKindLabel('landmark'), '名所');
    assert.equal(placeKindLabel('city'), '都市');
    assert.equal(placeKindLabel('other'), '地点');
    assert.equal(placeKindLabel(undefined), '地点');
  });

  it('never zooms in closer than z14 when flying to a result', () => {
    assert.equal(searchResultZoom(10), 14);
    assert.equal(searchResultZoom(14), 14);
    assert.equal(searchResultZoom(16.4), 16.4);
    assert.equal(searchResultZoom(Number.NaN), 14);
  });

  it('prefers a typed start, then the current location, then no route', () => {
    assert.deepEqual(chooseRouteStart('  東京駅  ', null), { kind: 'name', name: '東京駅' });
    assert.deepEqual(chooseRouteStart('', { lat: 35.68, lon: 139.76 }), {
      kind: 'point',
      point: { name: '現在地', lat: 35.68, lon: 139.76 },
    });
    assert.deepEqual(chooseRouteStart('   ', { lat: 1, lon: 2 }), {
      kind: 'point',
      point: { name: '現在地', lat: 1, lon: 2 },
    });
    assert.equal(chooseRouteStart('   ', null), null);
  });
});
