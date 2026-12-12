// Tool pages (Mail / Translate / Maps) adopt the Arcade-style shell:
// full-width content, right rail always hidden, left nav on the right edge.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

const TOOL_PAGES = [
  'mail-page',
  'mail-thread-page',
  'mail-compose-page',
  'mail-settings-page',
  'translate-page',
  'maps-page',
] as const;

const OVERRIDES = '../src/styles/legacy/overrides.css';
const PAGES_CSS = '../src/styles/redesign/pages.css';

/** The block appended after the Arcade QoL rules in overrides.css. */
function toolLayoutBlock(): string {
  const css = read(OVERRIDES);
  const start = css.indexOf('Tool pages — Arcade-style shell');
  assert.ok(start >= 0, 'tool layout block marker comment is present');
  return css.slice(start);
}

/** Split a CSS snippet into individual rules, ignoring comments. */
function rulesOf(snippet: string): string[] {
  return snippet
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('}')
    .map((rule) => rule.trim())
    .filter(Boolean);
}

describe('Arcade-style layout for tool pages', () => {
  it('targets every tool page container with an #app-scoped :has() selector', () => {
    const block = toolLayoutBlock();
    for (const page of TOOL_PAGES) {
      assert.ok(block.includes(`#app .main-container:has(.${page})`), `container selector for .${page}`);
    }
  });

  it('stretches the tool page containers to the full width', () => {
    const container = rulesOf(toolLayoutBlock()).find(
      (rule) => rule.includes(':has(.mail-page)') && rule.includes('max-width: 100%'),
    );
    assert.ok(container, 'container stretch rule');
    for (const page of TOOL_PAGES) {
      assert.ok(container.includes(`#app .main-container:has(.${page})`), `.${page} in container rule`);
    }
    assert.match(container, /max-width: 100%;/);
    assert.match(container, /width: 100%;/);
  });

  it('hides the right panel for every tool page', () => {
    const rightPanel = rulesOf(toolLayoutBlock()).find(
      (rule) => rule.includes('.right-panel') && rule.includes('display: none'),
    );
    assert.ok(rightPanel, 'right panel hide rule');
    for (const page of TOOL_PAGES) {
      assert.ok(rightPanel.includes(`.main-container:has(.${page}) .right-panel`), `.${page} right rail hidden`);
    }
  });

  it('moves the left nav to the right edge with order:99', () => {
    const nav = rulesOf(toolLayoutBlock()).find((rule) => rule.includes('> .left-nav'));
    assert.ok(nav, 'left nav rule');
    for (const page of TOOL_PAGES) {
      assert.ok(nav.includes(`.main-container:has(.${page}) > .left-nav`), `.${page} left nav rule`);
    }
    assert.match(nav, /order: 99;/);
    assert.match(nav, /border-left: 1px solid var\(--border\);/);
    assert.match(nav, /border-right: 0;/);
  });

  it('makes the main content flexible and full width', () => {
    const content = rulesOf(toolLayoutBlock()).find(
      (rule) => rule.includes('> .main-content') && rule.includes('flex: 1 1 auto'),
    );
    assert.ok(content, 'main content rule');
    for (const page of TOOL_PAGES) {
      // Direct child and descendant forms, like the Arcade block above.
      assert.ok(content.includes(`.main-container:has(.${page}) > .main-content`), `.${page} direct`);
      assert.ok(content.includes(`.main-container:has(.${page}) .main-content`), `.${page} descendant`);
    }
    assert.match(content, /flex: 1 1 auto;/);
    assert.match(content, /min-width: 0;/);
    assert.match(content, /max-width: none;/);
    assert.match(content, /width: 100%;/);
    assert.match(content, /border-right: 0;/);
  });

  it('lets each tool page surface fill its column', () => {
    const surface = rulesOf(toolLayoutBlock()).find(
      (rule) => rule.includes('.translate-page') && rule.includes('margin-inline: 0'),
    );
    assert.ok(surface, 'page surface rule');
    for (const page of TOOL_PAGES) {
      assert.ok(surface.includes(`.main-container:has(.${page}) .${page}`), `.${page} surface widened`);
    }
    assert.match(surface, /max-width: none;/);
    assert.match(surface, /width: 100%;/);
  });

  it('leaves the full-screen desktop layout alone', () => {
    // The tool block must not touch computers or arcade.
    const block = toolLayoutBlock();
    assert.doesNotMatch(block, /\.computers-page|\.arcade-page/);

    // The computers rules are still in place (locked in by computers.test.ts).
    const pages = read(PAGES_CSS);
    assert.match(pages, /#app \.main-container:has\(\.computers-page\) \{\s*max-width: 100% !important;/);
    assert.match(
      pages,
      /#app \.main-container:has\(\.computers-page\) > \.left-nav,\s*\n#app \.main-container:has\(\.computers-page\) > \.right-panel,[\s\S]{0,120}\.right-panel \{\s*display: none;/,
    );
    assert.match(
      pages,
      /#app \.main-container:has\(\.computers-page\) > \.main-content \{\s*flex: 1 1 auto !important;/,
    );

    // And the mail right-rail rule it mirrors is untouched.
    assert.match(
      pages,
      /\.main-container:has\(\.mail-page\) \.right-panel,\s*\n\.main-container:has\(\.mail-thread-page\) \.right-panel,/,
    );
  });
});
