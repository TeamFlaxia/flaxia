// Command palette matching (src/lib/command-palette/filter.ts).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterPaletteItems, scoreMatch } from '../src/lib/command-palette/filter.ts';

describe('scoreMatch', () => {
  it('ranks prefix above substring above subsequence', () => {
    assert.ok(scoreMatch('hom', 'Home') > scoreMatch('hom', 'Go home now'));
    assert.ok(scoreMatch('hom', 'Go home now') > scoreMatch('hom', 'h_o_m_e'));
    assert.equal(scoreMatch('xyz', 'Home'), 0);
  });

  it('is case-insensitive and trims', () => {
    assert.ok(scoreMatch('  HOME ', 'home') > 0);
    assert.equal(scoreMatch('home', 'home'), 100);
  });

  it('empty query matches everything', () => {
    assert.equal(scoreMatch('', 'anything'), 1);
    assert.equal(scoreMatch('   ', 'anything'), 1);
  });
});

describe('filterPaletteItems', () => {
  const items = [
    { id: 'home', text: 'Home', keywords: ['ホーム'] },
    { id: 'settings', text: 'Settings', keywords: ['設定'] },
    { id: 'search-web', text: 'Search the web' },
  ];

  it('returns input order for an empty query', () => {
    assert.deepEqual(
      filterPaletteItems(items, '').map((i) => i.id),
      ['home', 'settings', 'search-web'],
    );
  });

  it('filters and orders by score, matching keyword aliases', () => {
    // 'set' also subsequence-matches 'Search the web' (s…e…t), ranked below the prefix hit.
    assert.deepEqual(
      filterPaletteItems(items, 'set').map((i) => i.id),
      ['settings', 'search-web'],
    );
    assert.deepEqual(
      filterPaletteItems(items, 'ホーム').map((i) => i.id),
      ['home'],
    );
    assert.deepEqual(
      filterPaletteItems(items, 'se').map((i) => i.id),
      ['settings', 'search-web'],
    );
  });

  it('returns [] when nothing matches', () => {
    assert.deepEqual(filterPaletteItems(items, 'qqqq'), []);
  });
});
