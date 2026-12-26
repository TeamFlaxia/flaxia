import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commandShortcutLabel, liveShortcutRows } from '../src/lib/shortcuts.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function readLocale(lang: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, 'public/locales', `${lang}.json`), 'utf8')) as Record<string, unknown>;
}

function resolveKey(dict: Record<string, unknown>, key: string): unknown {
  if (key in dict) return dict[key];
  return key.split('.').reduce<unknown>((node, part) => {
    if (node && typeof node === 'object' && part in node) {
      return (node as Record<string, unknown>)[part];
    }
    return undefined;
  }, dict);
}

describe('shortcut registry', () => {
  it('returns a non-empty command shortcut label', () => {
    const label = commandShortcutLabel();
    assert.ok(label === '⌘K' || label === 'Ctrl K', `unexpected shortcut label: ${label}`);
  });

  it('lists only bindings with live locale labels in both en and ja', () => {
    const en = readLocale('en');
    const ja = readLocale('ja');
    const rows = liveShortcutRows();

    assert.ok(rows.length >= 2);
    for (const row of rows) {
      assert.ok(row.keys.trim().length > 0, `empty keys for ${row.labelKey}`);
      assert.equal(typeof resolveKey(en, row.labelKey), 'string', `missing en locale key: ${row.labelKey}`);
      assert.equal(typeof resolveKey(ja, row.labelKey), 'string', `missing ja locale key: ${row.labelKey}`);
    }
  });
});
