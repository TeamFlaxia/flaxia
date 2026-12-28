// Guardrail: Svelte Theia components that call `iconMarkup(...)` from the
// template must import it. Svelte compiles unknown template identifiers as
// globals, so a missing import only fails at runtime (e.g. ReferenceError on
// `/theia` in production).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const THEIA_DIR = join(ROOT, 'src/lib/svelte/theia');

describe('Theia Svelte template imports', () => {
  it('imports iconMarkup in every Theia component that calls it', () => {
    const offenders: string[] = [];
    for (const entry of readdirSync(THEIA_DIR, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.svelte')) continue;
      const full = join(THEIA_DIR, entry.name);
      const source = readFileSync(full, 'utf8');
      if (!/\biconMarkup\s*\(/.test(source)) continue;
      const scriptEnd = source.indexOf('</script>');
      const script = scriptEnd === -1 ? '' : source.slice(0, scriptEnd);
      const imported = /import\s*\{[^}]*\biconMarkup\b[^}]*\}\s*from\s*['"][^'"]*icons\.ts['"]/.test(script);
      if (!imported) offenders.push(relative(ROOT, full));
    }
    assert.deepEqual(offenders, [], `Add \`import { iconMarkup } from '../../icons.ts'\` to: ${offenders.join(', ')}`);
  });
});
