import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  haversineKm,
  omtEngineMode,
  omtRouteErrorMessage,
  routeLengthKm,
  tileTemplateFromTileJson,
} from '../src/lib/maps/omt-route-core.ts';

// Tokyo Station -> Shinjuku Station.
const TOKYO_STATION: [number, number] = [139.7671, 35.6812];
const SHINJUKU: [number, number] = [139.7005, 35.6595];

describe('omt route mode mapping', () => {
  it('maps the app modes onto omt-router engine modes', () => {
    assert.equal(omtEngineMode('auto'), 'car');
    assert.equal(omtEngineMode('pedestrian'), 'pedestrian');
    assert.equal(omtEngineMode('bicycle'), 'bicycle');
  });
});

describe('omt route length', () => {
  it('measures a known coordinate pair with haversine', () => {
    // Straight-line Tokyo Station -> Shinjuku is about 6.4 km.
    const distance = haversineKm(TOKYO_STATION, SHINJUKU);
    assert.ok(distance > 6.3 && distance < 6.6, `unexpected distance: ${distance}`);
    assert.equal(haversineKm(TOKYO_STATION, TOKYO_STATION), 0);
  });

  it('sums each segment of a route line', () => {
    const midpoint: [number, number] = [139.7338, 35.67035];
    const total = routeLengthKm([TOKYO_STATION, midpoint, SHINJUKU]);
    const direct = haversineKm(TOKYO_STATION, SHINJUKU);
    assert.ok(total >= direct && total < direct * 1.001, `unexpected total: ${total} vs ${direct}`);
    assert.equal(routeLengthKm([]), 0);
    assert.equal(routeLengthKm([TOKYO_STATION]), 0);
  });
});

describe('omt route errors', () => {
  it('maps router failure reasons to readable messages', () => {
    assert.equal(omtRouteErrorMessage('poor_snap'), '出発地または目的地が道路から離れています');
    assert.equal(omtRouteErrorMessage('no_node'), 'この地域の道路データが見つかりませんでした');
    assert.equal(omtRouteErrorMessage('something_else'), 'ルートが見つかりませんでした');
    assert.equal(omtRouteErrorMessage(undefined), 'ルートが見つかりませんでした');
  });
});

describe('omt tile template', () => {
  it('selects the first tile URL from a TileJSON object', () => {
    const tileJson = {
      tilejson: '3.0.0',
      tiles: ['https://tiles.openfreemap.org/planet/20261122_124456_pt/{z}/{x}/{y}.pbf'],
      minzoom: 0,
      maxzoom: 14,
    };
    assert.equal(
      tileTemplateFromTileJson(tileJson),
      'https://tiles.openfreemap.org/planet/20261122_124456_pt/{z}/{x}/{y}.pbf',
    );
  });

  it('skips invalid entries and rejects a missing template', () => {
    assert.equal(
      tileTemplateFromTileJson({ tiles: [null, '', 'https://example.test/{z}/{x}/{y}.pbf'] }),
      'https://example.test/{z}/{x}/{y}.pbf',
    );
    assert.throws(() => tileTemplateFromTileJson({ tiles: [] }), /取得先/);
    assert.throws(() => tileTemplateFromTileJson({}), /取得先/);
    assert.throws(() => tileTemplateFromTileJson(null), /取得先/);
  });
});
