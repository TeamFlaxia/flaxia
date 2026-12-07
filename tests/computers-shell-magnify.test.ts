// Flaxia Computers: the Dock's magnification math (src/lib/computers/shell/magnify.ts).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MagnifyItem } from '../src/lib/computers/shell/magnify.ts';
import { MAG_MAX, MAG_REACH, magnifies, magnifyItems } from '../src/lib/computers/shell/magnify.ts';

const close = (actual: number, expected: number): void =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

const tile = (left: number, width = 40, yes = true): MagnifyItem => ({ left, width, tile: yes });

// Three 40px tiles with 4px gaps: centres at 20, 64 and 108.
const row = [tile(0), tile(44), tile(88)];

describe('magnifyItems', () => {
  it('grows the tile under the pointer the most', () => {
    const { items } = magnifyItems(64, row);
    assert.ok(items[1]!.grow > items[0]!.grow);
    assert.ok(items[1]!.grow > items[2]!.grow);
    // At the centre t = 0: the full (MAG_MAX - 1) of its width.
    close(items[1]!.grow, 40 * (MAG_MAX - 1));
    close(items[1]!.scale, MAG_MAX);
  });

  it('falls off symmetrically to both sides', () => {
    const { items, growLeft, growRight } = magnifyItems(64, row);
    close(items[0]!.grow, items[2]!.grow);
    close(growLeft, growRight);
    assert.ok(items[0]!.grow > 0);
    assert.ok(items[0]!.grow < items[1]!.grow);
  });

  it('reaches exactly MAG_REACH units', () => {
    const unit = 44; // a 40px tile plus the 4px gap
    const at = (left: number) => magnifyItems(0, [tile(0), tile(left)]).items[1]!.grow;
    // The second tile's centre is exactly at the reach: no growth.
    assert.equal(at(MAG_REACH * unit - 20), 0);
    assert.ok(at(MAG_REACH * unit - 21) > 0);
  });

  it('never grows non-tile items', () => {
    const { items } = magnifyItems(20, [tile(0, 40, false), tile(44, 40, false)]);
    for (const it of items) {
      assert.equal(it.grow, 0);
      assert.equal(it.scale, 1);
    }
  });

  it('keeps growLeft + growRight equal to the total growth', () => {
    for (const x of [-100, 0, 20, 64, 100, 200]) {
      const { items, growLeft, growRight } = magnifyItems(x, row);
      const total = items.reduce((sum, it) => sum + it.grow, 0);
      close(growLeft + growRight, total);
      assert.ok(growLeft >= -1e-9 && growRight >= -1e-9);
    }
  });

  it('is safe with no items', () => {
    assert.deepEqual(magnifyItems(10, []), { items: [], growLeft: 0, growRight: 0 });
  });

  it('grows a wider tile proportionally', () => {
    const narrow = magnifyItems(20, [tile(0, 40)]).items[0]!;
    const wide = magnifyItems(40, [tile(0, 80)]).items[0]!;
    close(narrow.grow, 40 * (MAG_MAX - 1));
    close(wide.grow, 80 * (MAG_MAX - 1));
    close(wide.grow, narrow.grow * 2);
    close(wide.scale, narrow.scale);
  });
});

describe('magnifies', () => {
  it('needs a fine pointer, no reduced motion and a full Dock', () => {
    assert.equal(magnifies({ finePointer: true, reducedMotion: false, compact: false }), true);
    assert.equal(magnifies({ finePointer: false, reducedMotion: false, compact: false }), false);
    assert.equal(magnifies({ finePointer: true, reducedMotion: true, compact: false }), false);
    assert.equal(magnifies({ finePointer: true, reducedMotion: false, compact: true }), false);
  });
});
