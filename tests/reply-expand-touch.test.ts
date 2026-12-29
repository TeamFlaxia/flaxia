// Mobile touch regression: the nested reply expand button sits inside the
// left-edge drawer swipe catch strip (fixed, 28px wide). It must stay clear of
// that strip by layout offset on mobile (not by raising z-index above page
// chrome/nav) so taps reach the button.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const timelineCss = readFileSync(new URL('../src/styles/redesign/timeline.css', import.meta.url), 'utf8');
const mainCss = readFileSync(new URL('../src/styles/main.css', import.meta.url), 'utf8');

function blocks(source: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [...source.matchAll(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`, 'g'))];
  return matches.map((match) => match[1] ?? '');
}

function property(block: string, name: string): string | null {
  const match = block.match(new RegExp(`(?:^|[;\\n])\\s*${name}\\s*:\\s*([^;]+)`));
  return match?.[1]?.trim() ?? null;
}

function px(value: string | null): number {
  return Number.parseFloat((value ?? '').replace(/px$/, ''));
}

describe('reply expand button touch clearance', () => {
  it('clears the mobile left-edge swipe catch zone by layout without outranking page chrome', () => {
    const catchBlock = blocks(mainCss, '.left-nav-swipe-catch')[0] ?? '';
    assert.equal(property(catchBlock, 'position'), 'fixed');
    const catchWidth = px(property(catchBlock, 'width'));
    assert.ok(catchWidth > 0, 'left-nav swipe catch needs a numeric width');

    const buttonBlocks = blocks(timelineCss, '.reply-expand-button');
    assert.ok(buttonBlocks.length > 0);
    for (const block of buttonBlocks) {
      const z = px(property(block, 'z-index'));
      assert.ok(Number.isNaN(z) || z < 1000, 'reply expand button must not stack above page chrome/nav');
    }
    const mobileMargin = buttonBlocks
      .map((block) => px(property(block, 'margin-left')))
      .find((value) => Number.isFinite(value));
    assert.ok(
      (mobileMargin ?? 0) > 0,
      'reply expand button needs a mobile margin-left offset clear of the swipe catch',
    );

    const nestedMargin = px(property(blocks(timelineCss, '.reply-node--nested').at(-1) ?? '', 'margin-left'));
    // The actual DOM chain is .thread-page (display: contents, no padding) >
    // .thread-replies (no horizontal padding) > .reply-node--nested >
    // .reply-node-row > .reply-expand-button. The button gets its offset from
    // the nested reply indent plus the mobile margin-left, so require positive
    // clearance beyond the catch strip, not just equality.
    const clearLeft = nestedMargin + (mobileMargin ?? 0);
    assert.ok(
      clearLeft > catchWidth,
      `reply expand button left edge (${clearLeft}px) must clear the swipe catch width (${catchWidth}px)`,
    );
  });
});
