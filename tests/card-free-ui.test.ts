// Card-free UI guardrail: card-style surfaces stay flat (no positive
// border-radius, no box-shadow, no full four-sided border). The script is the
// enforcement; these tests prove it fails on violations and passes on the
// current flattened repo.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function runCheck(args: string[] = []) {
  return spawnSync(process.execPath, ['scripts/check-card-free.mjs', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

describe('card-free UI', () => {
  it('passes on the current repo', () => {
    const result = runCheck();
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    assert.equal(result.status, 0, output);
    assert.match(output, /card-free UI check passed/);
  });

  it('flags border-radius, box-shadow and full borders on card surfaces', () => {
    const dir = mkdtempSync(join(tmpdir(), 'flaxia-card-free-'));
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(
        join(dir, 'src', 'bad.css'),
        '.foo-card { border-radius: 8px; box-shadow: var(--shadow-xs); border: 1px solid var(--border); }\n',
      );

      const bad = runCheck(['--root', dir]);
      const badOutput = `${bad.stdout ?? ''}${bad.stderr ?? ''}`;
      assert.equal(bad.status, 1, badOutput);
      assert.match(badOutput, /border-radius/);
      assert.match(badOutput, /box-shadow/);
      assert.match(badOutput, /border/);
      assert.match(badOutput, /\.foo-card/);

      writeFileSync(
        join(dir, 'src', 'bad.css'),
        '.ok-card { border-radius: 0; box-shadow: none; border: 0; border-bottom: 1px solid var(--border); }\n',
      );
      const clean = runCheck(['--root', dir]);
      const cleanOutput = `${clean.stdout ?? ''}${clean.stderr ?? ''}`;
      assert.equal(clean.status, 0, cleanOutput);
      assert.match(cleanOutput, /card-free UI check passed \(1 files scanned\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
