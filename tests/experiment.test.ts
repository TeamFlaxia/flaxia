// A/B variant assignment must be deterministic per id and split ~50/50.
import assert from 'node:assert/strict';
import { test } from 'node:test';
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
