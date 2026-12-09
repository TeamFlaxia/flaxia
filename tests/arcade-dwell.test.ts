import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pauseDwell, readDwell, resumeDwell, startDwell } from '../src/lib/arcade/events-core.ts';

test('dwell accumulates only while the clock is running', () => {
  let clock = startDwell(1000);
  assert.equal(readDwell(clock, 1500), 500);

  clock = pauseDwell(clock, 1500);
  assert.equal(readDwell(clock, 5000), 500, 'hidden time must not count as play time');

  clock = resumeDwell(clock, 5000);
  assert.equal(readDwell(clock, 5500), 1000);
});

test('pause and resume are idempotent', () => {
  let clock = startDwell(0);
  clock = pauseDwell(clock, 100);
  clock = pauseDwell(clock, 200);
  assert.equal(readDwell(clock, 300), 100);

  clock = resumeDwell(clock, 300);
  clock = resumeDwell(clock, 400);
  assert.equal(readDwell(clock, 500), 300);
});

test('a reversed clock never subtracts time', () => {
  let clock = startDwell(1000);
  assert.equal(readDwell(clock, 500), 0);
  clock = pauseDwell(clock, 500);
  assert.equal(clock.accumulatedMs, 0);
});
