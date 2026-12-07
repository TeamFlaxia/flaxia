// A/B variant assignment must be deterministic per id and split ~50/50.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isReturningVisit } from '../src/lib/engagement-tracker.ts';
import { variantForId } from '../src/lib/experiment.ts';

test('variantForId is deterministic for the same id', () => {
  for (const id of ['user-1', 'anon-uuid', '', 'flaxia', '日本語id', 'x'.repeat(1000)]) {
    assert.equal(variantForId(id), variantForId(id));
  }
  const first = variantForId('stable-id');
  for (let i = 0; i < 10; i++) assert.equal(variantForId('stable-id'), first);
});

test('variantForId returns only control|variant', () => {
  for (let i = 0; i < 100; i++) {
    const variant = variantForId(`id-${i}`);
    assert.ok(variant === 'control' || variant === 'variant');
  }
});

test('100 ids produce both control and variant', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 100; i++) seen.add(variantForId(`user-${i}`));
  assert.ok(seen.has('control'), 'no control in 100 ids');
  assert.ok(seen.has('variant'), 'no variant in 100 ids');
});

test('isReturningVisit only counts a return after the threshold', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const hour = 60 * 60 * 1000;
  assert.equal(isReturningVisit(now - 7 * hour, now), true);
  assert.equal(isReturningVisit(now - 1 * hour, now), false);
  assert.equal(isReturningVisit(0, now), false);
  assert.equal(isReturningVisit(Number.NaN, now), false);
});
