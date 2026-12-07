// SPDX-License-Identifier: AGPL-3.0-only
// Flaxia Computers shell icon module.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COMPUTERS_ICONS, type ComputersIconName, icon } from '../src/lib/computers/shell/icons.ts';

const names = Object.keys(COMPUTERS_ICONS) as ComputersIconName[];

describe('Flaxia Computers shell icons', () => {
  it('registers a unique name for every icon', () => {
    assert.ok(names.length >= 50, `expected the full chrome set, got ${names.length}`);
    assert.equal(new Set(names).size, names.length);
    for (const name of names) {
      const entry = COMPUTERS_ICONS[name];
      assert.ok(typeof entry === 'string' || typeof entry === 'function', `${name} has an entry`);
    }
  });

  it('renders every registry entry as a complete svg', () => {
    for (const name of names) {
      const markup = icon(name);
      assert.ok(markup.startsWith('<svg'), `${name} starts with <svg`);
      assert.ok(markup.includes('viewBox'), `${name} has a viewBox`);
      assert.ok(markup.endsWith('</svg>'), `${name} closes its svg`);
      assert.ok(markup.length > '<svg></svg>'.length, `${name} has artwork`);
    }
  });

  it('uses the 24-unit viewBox except for the mark', () => {
    for (const name of names) {
      const viewBox = name === 'mark' ? '0 0 32 32' : '0 0 24 24';
      assert.ok(icon(name).includes(`viewBox="${viewBox}"`), `${name} uses ${viewBox}`);
    }
  });

  it('honours the requested size', () => {
    const markup = icon('terminal', 32);
    assert.ok(markup.includes('width="32"'), 'width is 32');
    assert.ok(markup.includes('height="32"'), 'height is 32');
  });

  it('varies parametric icons by their options', () => {
    assert.notEqual(icon('tile', 16, { side: 'left' }), icon('tile', 16, { side: 'right' }));
    assert.notEqual(icon('net', 16, { off: true }), icon('net'));
    assert.notEqual(icon('tailscale', 16, { kind: 'pending' }), icon('tailscale', 16, { kind: 'attention' }));
    assert.notEqual(icon('speaker', 16, { waves: true }), icon('speaker', 16, { muted: true }));
    assert.notEqual(icon('fullscreen', 16, { on: true }), icon('fullscreen', 16, { on: false }));
  });

  it('keeps the markup static and trusted', () => {
    const allOptions = { side: 'right', off: true, kind: 'attention', waves: true, muted: true, on: true };
    for (const name of names) {
      for (const markup of [icon(name), icon(name, 16, allOptions)]) {
        assert.ok(!markup.includes('<script'), `${name} has no <script`);
        assert.ok(!markup.includes('onload='), `${name} has no onload=`);
      }
    }
  });
});
