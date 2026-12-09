import assert from 'node:assert';
import { test } from 'node:test';
import { areaPath, labelIndices, linePath, nearestIndex, niceScale, scaleTicks } from '../src/lib/analytics-chart.ts';

test('niceScale covers the maximum with a readable step', () => {
  const scale = niceScale(95);
  assert.ok(scale.top >= 95, `top ${scale.top} should cover 95`);
  assert.deepEqual(scaleTicks(scale), [0, 20, 40, 60, 80, 100]);
});

test('niceScale handles empty or tiny series', () => {
  assert.deepEqual(niceScale(0), { top: 1, step: 1 });
  assert.deepEqual(niceScale(Number.NaN), { top: 1, step: 1 });
  assert.deepEqual(scaleTicks(niceScale(0.4)), [0, 0.1, 0.2, 0.3, 0.4]);
});

test('labelIndices always includes both ends', () => {
  assert.deepEqual(labelIndices(7, 10), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(labelIndices(90, 5), [0, 22, 45, 67, 89]);
  assert.deepEqual(labelIndices(1, 5), [0]);
  assert.deepEqual(labelIndices(0, 5), []);
});

test('nearestIndex clamps and rounds to the closest point', () => {
  assert.equal(nearestIndex(0, 7), 0);
  assert.equal(nearestIndex(1, 7), 6);
  assert.equal(nearestIndex(0.5, 7), 3);
  assert.equal(nearestIndex(-2, 7), 0);
  assert.equal(nearestIndex(0.51, 0), 0);
});

test('line and area paths connect the points', () => {
  const points = [
    { x: 0, y: 10 },
    { x: 5, y: 5 },
    { x: 10, y: 8 },
  ];
  assert.equal(linePath(points), 'M0,10 L5,5 L10,8');
  assert.equal(areaPath(points, 20), 'M0,10 L5,5 L10,8 L10,20 L0,20 Z');
});
