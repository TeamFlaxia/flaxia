// SPDX-License-Identifier: AGPL-3.0-only
// Node native tests for the framework-free shell modules: snapping geometry
// and effect keyframes (no Web Animations needed).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLOSE_TO,
  EFFECT_EASE,
  EFFECT_MS,
  effectFrames,
  GENIE,
  genieMid,
  INPLACE,
  into,
  lerp,
  MIN_MS,
  mapTo,
  OPEN_FROM,
  scaled,
} from '../src/lib/computers/shell/effects.ts';
import {
  anchorTile,
  nextTile,
  SNAP_CORNER,
  SNAP_EDGE,
  SNAP_GAP,
  tileRect,
  zoneAt,
} from '../src/lib/computers/shell/snap.ts';

function closeTo(actual: number, expected: number, eps = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} is not within ${eps} of ${expected}`);
}

describe('snap: tileRect', () => {
  const area = { w: 1000, h: 700 };

  it('splits the workspace into halves with the gap on every side', () => {
    const left = tileRect('left', area);
    const right = tileRect('right', area);
    assert.deepEqual(left, { x: SNAP_GAP, y: SNAP_GAP, w: 488, h: 684 });
    assert.deepEqual(right, { x: 504, y: SNAP_GAP, w: 488, h: 684 });
    assert.equal(left.x + left.w + SNAP_GAP, right.x);
    assert.equal(right.x + right.w + SNAP_GAP, area.w);
    assert.equal(left.y + left.h + SNAP_GAP, area.h);
  });

  it('splits into quarters sharing the halves', () => {
    assert.deepEqual(tileRect('tl', area), { x: 8, y: 8, w: 488, h: 338 });
    assert.deepEqual(tileRect('tr', area), { x: 504, y: 8, w: 488, h: 338 });
    assert.deepEqual(tileRect('bl', area), { x: 8, y: 354, w: 488, h: 338 });
    assert.deepEqual(tileRect('br', area), { x: 504, y: 354, w: 488, h: 338 });
  });

  it('gives the odd pixel to the right and bottom tiles', () => {
    const odd = { w: 1001, h: 701 };
    assert.equal(tileRect('left', odd).w, 488);
    assert.equal(tileRect('right', odd).w, 489);
    assert.equal(tileRect('tl', odd).h, 338);
    assert.equal(tileRect('bl', odd).h, 339);
    assert.equal(tileRect('br', odd).x, 504);
  });

  it('honours a custom gap', () => {
    assert.deepEqual(tileRect('left', { w: 100, h: 100 }, 0), { x: 0, y: 0, w: 50, h: 100 });
    assert.deepEqual(tileRect('br', { w: 100, h: 100 }, 0), { x: 50, y: 50, w: 50, h: 50 });
  });
});

describe('snap: anchorTile', () => {
  const area = { w: 1000, h: 700 };

  it('anchors against the outer side and corner of the tile', () => {
    const r = tileRect('left', area);
    assert.deepEqual(anchorTile('left', r, { w: 300, h: 200 }, area), { x: r.x, y: r.y, w: 300, h: 200 });
    assert.deepEqual(anchorTile('right', r, { w: 300, h: 200 }, area), {
      x: r.x + r.w - 300,
      y: r.y,
      w: 300,
      h: 200,
    });
    assert.deepEqual(anchorTile('bl', r, { w: 300, h: 200 }, area), {
      x: r.x,
      y: r.y + r.h - 200,
      w: 300,
      h: 200,
    });
    assert.deepEqual(anchorTile('br', r, { w: 300, h: 200 }, area), {
      x: r.x + r.w - 300,
      y: r.y + r.h - 200,
      w: 300,
      h: 200,
    });
  });

  it('keeps an oversized window inside the workspace where it can', () => {
    assert.deepEqual(anchorTile('br', tileRect('br', area), { w: 1200, h: 800 }, area), {
      x: 0,
      y: 0,
      w: 1200,
      h: 800,
    });
  });
});

describe('snap: zoneAt', () => {
  const area = { w: 1000, h: 700 };

  it('snaps the side edges to halves away from the corners', () => {
    assert.equal(zoneAt({ x: 0, y: 300 }, area, 0), 'left');
    assert.equal(zoneAt({ x: SNAP_EDGE - 1, y: 300 }, area, 0), 'left');
    assert.equal(zoneAt({ x: area.w - SNAP_EDGE, y: 300 }, area, 0), 'right');
    assert.equal(zoneAt({ x: area.w + 50, y: 300 }, area, 0), 'right');
    assert.equal(zoneAt({ x: -50, y: 300 }, area, 0), 'left');
    assert.equal(zoneAt({ x: SNAP_EDGE, y: 300 }, area, 0), null);
  });

  it('turns the side edges into quarters near a corner', () => {
    assert.equal(zoneAt({ x: 2, y: 0 }, area, 0), 'tl');
    assert.equal(zoneAt({ x: 2, y: SNAP_CORNER - 1 }, area, 0), 'tl');
    assert.equal(zoneAt({ x: 2, y: SNAP_CORNER }, area, 0), 'left');
    assert.equal(zoneAt({ x: 998, y: 0 }, area, 0), 'tr');
    assert.equal(zoneAt({ x: 2, y: area.h - SNAP_CORNER }, area, 0), 'bl');
    assert.equal(zoneAt({ x: 998, y: area.h }, area, 0), 'br');
  });

  it('maximizes at the top edge and takes top quarters near a side', () => {
    assert.equal(zoneAt({ x: 500, y: 0 }, area, 0), 'max');
    assert.equal(zoneAt({ x: 500, y: -20 }, area, 0), 'max');
    assert.equal(zoneAt({ x: SNAP_CORNER - 1, y: 0 }, area, 0), 'tl');
    assert.equal(zoneAt({ x: area.w - SNAP_CORNER, y: 0 }, area, 0), 'tr');
    assert.equal(zoneAt({ x: 500, y: SNAP_EDGE }, area, 0), null);
  });

  it('moves the top edge with pageTop', () => {
    assert.equal(zoneAt({ x: 500, y: 5 }, area, 0), 'max');
    assert.equal(zoneAt({ x: 500, y: 5 }, area, -40), null);
    assert.equal(zoneAt({ x: 500, y: -31 }, area, -40), 'max');
  });

  it('takes bottom quarters near a side and nothing between', () => {
    assert.equal(zoneAt({ x: 500, y: 699 }, area, 0), null);
    assert.equal(zoneAt({ x: 2, y: 699 }, area, 0), 'bl');
    assert.equal(zoneAt({ x: 998, y: 699 }, area, 0), 'br');
    assert.equal(zoneAt({ x: 500, y: area.h }, area, 0), null);
  });

  it('ignores an empty workspace', () => {
    assert.equal(zoneAt({ x: 0, y: 0 }, { w: 0, h: 700 }, 0), null);
    assert.equal(zoneAt({ x: 0, y: 0 }, { w: 1000, h: 0 }, 0), null);
  });
});

describe('snap: nextTile', () => {
  it('moves left and right between halves and across quarters', () => {
    assert.equal(nextTile(null, 'left'), 'left');
    assert.equal(nextTile('tr', 'left'), 'tl');
    assert.equal(nextTile('br', 'left'), 'bl');
    assert.equal(nextTile('right', 'left'), null);
    assert.equal(nextTile('tl', 'left'), 'tl');
    assert.equal(nextTile('max', 'left'), 'left');
    assert.equal(nextTile('left', 'right'), null);
    assert.equal(nextTile('tl', 'right'), 'tr');
    assert.equal(nextTile('bl', 'right'), 'br');
    assert.equal(nextTile('tr', 'right'), 'tr');
  });

  it('moves up into a half quarter or max', () => {
    assert.equal(nextTile('left', 'up'), 'tl');
    assert.equal(nextTile('right', 'up'), 'tr');
    assert.equal(nextTile('bl', 'up'), 'left');
    assert.equal(nextTile('br', 'up'), 'right');
    assert.equal(nextTile(null, 'up'), 'max');
    assert.equal(nextTile('max', 'up'), 'max');
    assert.equal(nextTile('tl', 'up'), 'tl');
  });

  it('moves down into quarters or back to the own geometry', () => {
    assert.equal(nextTile('max', 'down'), null);
    assert.equal(nextTile('left', 'down'), 'bl');
    assert.equal(nextTile('right', 'down'), 'br');
    assert.equal(nextTile('tl', 'down'), 'left');
    assert.equal(nextTile('tr', 'down'), 'right');
    assert.equal(nextTile('bl', 'down'), 'bl');
    assert.equal(nextTile(null, 'down'), null);
  });
});

describe('effects: constants', () => {
  it('matches the source timings', () => {
    assert.deepEqual(EFFECT_MS, { minimize: 300, restore: 280, open: 170, close: 140, flip: 200 });
    assert.equal(MIN_MS, 80);
  });

  it('matches the source curves', () => {
    assert.deepEqual(EFFECT_EASE, {
      minimize: 'cubic-bezier(.4, 0, .7, .4)',
      restore: 'cubic-bezier(.3, .6, .6, 1)',
      open: 'cubic-bezier(.2, .8, .2, 1)',
      close: 'cubic-bezier(.4, 0, 1, 1)',
      flip: 'cubic-bezier(.2, .8, .2, 1)',
    });
  });
});

describe('effects: geometry', () => {
  const E = { x: 100, y: 50, w: 400, h: 300 };

  it('lerps', () => {
    assert.equal(lerp(10, 20, 0), 10);
    assert.equal(lerp(10, 20, 1), 20);
    assert.equal(lerp(10, 20, 0.5), 15);
  });

  it('scales a rect around its centre', () => {
    assert.deepEqual(scaled(E, 0.5), { x: 200, y: 125, w: 200, h: 150 });
    assert.deepEqual(scaled(E, 1), E);
  });

  it('fits a rect into a tile, centred and keeping its shape', () => {
    const T = { x: 10, y: 600, w: 60, h: 60 };
    const r = into(E, T);
    closeTo(r.x, 10);
    closeTo(r.y, 607.5);
    closeTo(r.w, 60);
    closeTo(r.h, 45);
  });

  it('puts the genie middle between the window and its tile', () => {
    const m = genieMid({ x: 0, y: 0, w: 100, h: 100 }, { x: 0, y: 0, w: 20, h: 20 });
    closeTo(m.w, 50.4);
    closeTo(m.h, 82.4);
    closeTo(m.x, -4);
    closeTo(m.y, -12.8);
  });

  it('maps a box onto a rect with translate and scale', () => {
    assert.equal(
      mapTo({ x: 10, y: 20, w: 200, h: 100 }, { x: 30, y: 60, w: 400, h: 50 }),
      'translate(20px, 40px) scale(2, 0.5)',
    );
  });
});

describe('effects: effectFrames', () => {
  const E = { x: 100, y: 50, w: 400, h: 300 };
  const T = { x: 10, y: 600, w: 60, h: 60 };
  const rest = { transform: 'none', opacity: 1 };

  it('opens from a smaller scale with a fade-in', () => {
    assert.equal(OPEN_FROM, 0.94);
    assert.deepEqual(effectFrames('open', E), [{ transform: mapTo(E, scaled(E, OPEN_FROM)), opacity: 0 }, rest]);
  });

  it('closes to a smaller scale with a fade-out', () => {
    assert.equal(CLOSE_TO, 0.94);
    assert.deepEqual(effectFrames('close', E), [rest, { transform: mapTo(E, scaled(E, CLOSE_TO)), opacity: 0 }]);
  });

  it('minimizes in place without a tile', () => {
    assert.equal(INPLACE, 0.7);
    assert.deepEqual(effectFrames('minimize', E), [rest, { transform: mapTo(E, scaled(E, INPLACE)), opacity: 0 }]);
  });

  it('restores in place without a tile', () => {
    assert.deepEqual(effectFrames('restore', E), [{ transform: mapTo(E, scaled(E, INPLACE)), opacity: 0 }, rest]);
  });

  it('minimizes through the genie middle into the tile', () => {
    const frames = effectFrames('minimize', E, { tile: T });
    assert.equal(frames.length, 4);
    assert.deepEqual(
      frames.map((f) => f.offset),
      [0, GENIE.at, 0.5, 1],
    );
    assert.deepEqual(frames[0], { ...rest, offset: 0 });
    assert.equal(frames[1].transform, mapTo(E, genieMid(E, T)));
    assert.deepEqual(frames[2], { opacity: 1, offset: 0.5 });
    assert.equal(frames[3].transform, mapTo(E, into(E, T)));
    assert.equal(frames[3].opacity, 0);
    assert.equal(frames[3].offset, 1);
  });

  it('restores from the tile through the genie middle', () => {
    const frames = effectFrames('restore', E, { tile: T });
    assert.equal(frames.length, 4);
    assert.deepEqual(
      frames.map((f) => f.offset),
      [0, 0.4, 1 - GENIE.at, 1],
    );
    assert.equal(frames[0].transform, mapTo(E, into(E, T)));
    assert.equal(frames[0].opacity, 0);
    assert.deepEqual(frames[1], { opacity: 1, offset: 0.4 });
    assert.equal(frames[2].transform, mapTo(E, genieMid(E, T)));
    assert.deepEqual(frames[3], { ...rest, offset: 1 });
  });

  it('uses an interrupted start frame instead of the genie', () => {
    const start = { transform: 'matrix(1, 0, 0, 1, 5, 6)', opacity: '0.3' };
    assert.deepEqual(effectFrames('minimize', E, { tile: T, start }), [
      start,
      { transform: mapTo(E, into(E, T)), opacity: 0 },
    ]);
    assert.deepEqual(effectFrames('open', E, { start }), [start, rest]);
    assert.deepEqual(effectFrames('close', E, { start }), [
      start,
      { transform: mapTo(E, scaled(E, CLOSE_TO)), opacity: 0 },
    ]);
  });

  it('flips from the old box, keeping the interrupted opacity', () => {
    const from = { x: 0, y: 0, w: 200, h: 150 };
    assert.deepEqual(effectFrames('flip', E, { from }), [{ transform: mapTo(E, from), opacity: 1 }, rest]);
    assert.deepEqual(effectFrames('flip', E, { from, start: { transform: 'none', opacity: '0.5' } }), [
      { transform: mapTo(E, from), opacity: '0.5' },
      rest,
    ]);
  });

  it('flips from no transform when the old box is unknown', () => {
    assert.deepEqual(effectFrames('flip', E), [{ transform: 'none', opacity: 1 }, rest]);
  });
});
