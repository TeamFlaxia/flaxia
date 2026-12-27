// Design-language guardrail: the Flaxia design language (vendored from the
// flaxia-design-language repo) is the colour contract. These tests fail when
// the CSS drifts from it, when a new raw colour appears, or when a documented
// contrast minimum is no longer met.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { contrastRatio, resolvePairColor } from '@flaxia/design-language';
import { runCheck } from '@flaxia/design-language/check';
import {
  LEFT_NAV_WIDTH_DEFAULT,
  LEFT_NAV_WIDTH_MAX,
  LEFT_NAV_WIDTH_MIN,
  LEFT_NAV_WIDTH_VAR,
} from '../src/lib/left-nav-layout.ts';

const CONFIG_PATH = fileURLToPath(new URL('../design.config.json', import.meta.url));
const { spec, structure, drift, mirrors, colors } = runCheck(CONFIG_PATH);

function pxValue(value: string): number {
  const match = /^(\d+)px$/.exec(value);
  if (!match) throw new Error(`expected a px value, got ${value}`);
  return Number(match[1]);
}

test('the installed design language spec is version 2.0.0', async () => {
  const installed = JSON.parse(
    await readFile(new URL('../node_modules/@flaxia/design-language/design-language.json', import.meta.url), 'utf8'),
  ) as { version: string };
  assert.equal(installed.version, '2.0.0');
  assert.equal(spec.version, '2.0.0');
});

test('left nav width constants match the design language spec and tokens', () => {
  const nav = spec.layout.columns.nav;
  const light = spec.tokens.light;
  assert.equal(LEFT_NAV_WIDTH_DEFAULT, pxValue(nav.default));
  assert.equal(LEFT_NAV_WIDTH_MIN, pxValue(nav.min));
  assert.equal(LEFT_NAV_WIDTH_MAX, pxValue(nav.max));
  assert.equal(LEFT_NAV_WIDTH_DEFAULT, pxValue(light['--nav-width']));
  assert.equal(LEFT_NAV_WIDTH_MIN, pxValue(light['--nav-width-min']));
  assert.equal(LEFT_NAV_WIDTH_MAX, pxValue(light['--nav-width-max']));
  assert.equal(light['--nav-width'], nav.default);
  assert.equal(light['--nav-width-min'], nav.min);
  assert.equal(light['--nav-width-max'], nav.max);
  assert.equal(LEFT_NAV_WIDTH_VAR, '--flaxia-nav-width');
  // Nav tokens are light-only; the dark theme inherits them.
  assert.equal('--nav-width' in spec.tokens.dark, false);
});

test('font stacks have no monospace fallback in the spec', () => {
  const stacks: ReadonlyArray<readonly [string, string]> = [
    ['--font-sans', spec.tokens.light['--font-sans']],
    ['--font-display', spec.tokens.light['--font-display']],
  ];
  for (const [token, value] of stacks) {
    assert.ok(value.includes('Noto Sans'), `${token} should start with Noto Sans`);
    assert.ok(!/monospace/i.test(value), `${token} must not fall back to monospace`);
  }
});

test('design language spec is structurally valid', () => {
  assert.deepEqual(structure, []);
});

test('theme.css tokens match the design language contract', () => {
  assert.deepEqual(drift, []);
});

test('src/app.css mirrors the Flaxia colour tokens', () => {
  assert.deepEqual(mirrors, []);
});

test('no unapproved colour literals (baseline ratchet)', () => {
  assert.deepEqual(
    colors.unsupported,
    [],
    'Use HEX or rgb()/rgba() from the design language; hsl()/oklch()/lab()/color() bypass the palette.',
  );
  assert.deepEqual(
    colors.violations,
    [],
    'New raw colours must go through a design-language token. Add the colour to the design language deliberately, or reuse an existing token.',
  );
});

test('the colour baseline has no stale entries', () => {
  assert.deepEqual(
    colors.stale,
    [],
    'Baseline entries that are already approved or no longer used must be removed: npx flaxia-design update',
  );
});

test('required contrast pairs meet their minimums in both themes', () => {
  const failures: string[] = [];
  for (const pair of spec.accessibility.contrast.requiredPairs) {
    const foreground = resolvePairColor(spec, pair.theme, pair.foreground);
    const background = resolvePairColor(spec, pair.theme, pair.background);
    const ratio = contrastRatio(foreground, background);
    if (ratio + 1e-9 < pair.min) {
      failures.push(
        `${pair.theme}: ${pair.foreground} on ${pair.background} = ${ratio.toFixed(2)}:1 (< ${pair.min}:1)`,
      );
    }
  }
  assert.deepEqual(failures, []);
});

test('known contrast gaps are still documented', () => {
  const gaps = spec.accessibility.contrast.requiredPairs.filter((pair) => pair.status === 'known-gap');
  assert.ok(gaps.length > 0, 'known-gap pairs document the AA exceptions that must not get worse');
  for (const gap of gaps) {
    assert.equal(typeof gap.note, 'string');
    assert.ok(gap.note.length > 0, `${gap.foreground} on ${gap.background} needs a note`);
  }
});

test('documented post text colours exist in the palette', async () => {
  const markdown = await readFile(new URL('../docs/post-text-colors.md', import.meta.url), 'utf8');
  const names = new Set<string>();
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('|') || !line.includes('`')) continue;
    const columns = line.split('|').map((column) => column.trim());
    // | 色 | 英語 | 日本語 |
    for (const raw of (columns[2] ?? '').split('/')) {
      const name = raw.replaceAll('`', '').trim();
      if (name) names.add(name === 'grey' ? 'gray' : name);
    }
  }
  names.delete('rainbow');
  assert.ok(names.size >= 10, 'the post text colour table should document the palette');
  for (const name of names) {
    assert.ok(
      name in spec.color.palette['post-text'].light,
      `docs mention post text colour "${name}" but the design language does not define it`,
    );
    assert.ok(
      name in spec.color.palette['post-text'].dark,
      `docs mention post text colour "${name}" but the dark palette does not define it`,
    );
  }
});
