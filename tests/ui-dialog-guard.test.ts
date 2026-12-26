// UI consistency guard: native alert()/confirm()/prompt() dialogs are banned
// in app source. They ignore the design language, block the page, cannot be
// styled or localized consistently, and bypass the shared toast/dialog
// accessibility behaviour (focus trap, restore, live regions). Native
// prompt() additionally shows passwords and recovery phrases in plain text.
// Use showToast() for results, createConfirmDialog() for confirmations, and
// createPromptDialog() for single-line input.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if ((full.endsWith('.ts') || full.endsWith('.svelte')) && !full.includes('.generated.')) out.push(full);
  }
  return out;
}

/** Drop whole-line comments so prose quoting the banned calls cannot trip the guard. */
function scanableSource(source: string): string {
  return source
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
    })
    .join('\n');
}

// The lookbehind excludes Svelte's `{#each items as alert (key)}` syntax.
const NATIVE_DIALOG = /(?<!as )\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/;

describe('ui dialog guard', () => {
  it('never uses native alert()/confirm()/prompt() in app source', () => {
    const files = walk(join(ROOT, 'src'));
    const offenders = files
      .filter((file) => NATIVE_DIALOG.test(scanableSource(readFileSync(file, 'utf8'))))
      .map((file) => relative(ROOT, file));
    assert.deepEqual(
      offenders,
      [],
      `native alert()/confirm()/prompt() is banned (use showToast / createConfirmDialog / createPromptDialog): ${offenders.join(', ')}`,
    );
  });
});
