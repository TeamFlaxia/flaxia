// Sandbox ZIP preview errors can contain attacker-controlled ZIP entry paths
// (`Path too long: ${path}`, `File type not allowed: ${path}`) forwarded across
// the postMessage bridge. The composer renders them on the main app origin, so
// interpolating an error message into innerHTML is a DOM XSS sink.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function showGameErrorSource(): string {
  const source = readFileSync(join(ROOT, 'src/lib/file-preview.ts'), 'utf8');
  const start = source.indexOf('function showGameError(');
  assert.ok(start >= 0, 'showGameError should exist in src/lib/file-preview.ts');
  const end = source.indexOf('\n}\n', start);
  assert.ok(end > start, 'showGameError should have a closing brace');
  return source
    .slice(start, end + 2)
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
}

describe('composer game-preview error rendering', () => {
  it('never uses innerHTML in showGameError', () => {
    assert.doesNotMatch(showGameErrorSource(), /\binnerHTML\b/);
  });

  it('renders error details via textContent', () => {
    assert.match(showGameErrorSource(), /detail\.textContent\s*=/);
  });
});
