import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function runBuild(env: Record<string, string>) {
  return spawnSync(process.execPath, ['scripts/build-native-compute.mjs'], {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

test('staging script copies the host, unkernel package and optional Crowd binary', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'flaxia-native-compute-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const out = join(tmp, 'out');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, '.gitkeep'), '');
  const fakeCrowd = join(tmp, 'fake-node-native');
  writeFileSync(fakeCrowd, '#!/bin/sh\n');

  const result = runBuild({
    FLAXIA_NATIVE_COMPUTE_OUT: out,
    FLAXIA_NATIVE_COMPUTE_SKIP_NODE: '1',
    FLAXIA_NODE_NATIVE_BIN: fakeCrowd,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(out, '.gitkeep')), '.gitkeep must be preserved');
  assert.deepEqual(
    readFileSync(join(out, 'unkernel/host.mjs')),
    readFileSync(join(root, 'packages/flaxia-theia/host/unkernel-host.mjs')),
  );
  assert.ok(existsSync(join(out, 'unkernel/node_modules/unkernel/package.json')));
  assert.ok(existsSync(join(out, 'unkernel/node_modules/unkernel/dist/node.mjs')));
  assert.ok(existsSync(join(out, 'unkernel/node_modules/unkernel/THIRD-PARTY.md')));
  const crowdName = process.platform === 'win32' ? 'flaxia-node-native.exe' : 'flaxia-node-native';
  assert.ok(existsSync(join(out, crowdName)));
  const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  assert.equal(existsSync(join(out, nodeName)), false);

  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')) as {
    node: string;
    unkernel: { version: string | null };
    crowd: { version: string | null; capabilities: string[] } | null;
  };
  assert.equal(manifest.node, process.version);
  const unkernelPackage = JSON.parse(
    readFileSync(join(out, 'unkernel/node_modules/unkernel/package.json'), 'utf8'),
  ) as { version: string };
  assert.equal(manifest.unkernel.version, unkernelPackage.version);
  assert.ok(manifest.crowd);
  assert.ok(manifest.crowd.capabilities.includes('image-process'));
  assert.ok(manifest.crowd.version === null || typeof manifest.crowd.version === 'string');
});

test('staging script falls back when the Crowd binary is absent', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'flaxia-native-compute-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const out = join(tmp, 'out');
  const result = runBuild({
    FLAXIA_NATIVE_COMPUTE_OUT: out,
    FLAXIA_NATIVE_COMPUTE_SKIP_NODE: '1',
    FLAXIA_NODE_NATIVE_BIN: join(tmp, 'does-not-exist'),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Crowd native node not staged/i);
  assert.match(result.stderr, /falling back to the WebView node/i);
  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')) as {
    crowd: unknown;
  };
  assert.equal(manifest.crowd, null);
  const crowdName = process.platform === 'win32' ? 'flaxia-node-native.exe' : 'flaxia-node-native';
  assert.equal(existsSync(join(out, crowdName)), false);
});

test('desktop build configuration stages the native compute host', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.ok(
    (pkg.scripts['build:desktop'] ?? '').includes('node scripts/build-native-compute.mjs'),
    'build:desktop must stage the native compute host',
  );
  const tauriConfig = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.base.json'), 'utf8')) as {
    bundle: { resources: string[] };
  };
  assert.ok(tauriConfig.bundle.resources.includes('native-compute/'));
  const gitignore = readFileSync(join(root, 'src-tauri/.gitignore'), 'utf8');
  assert.match(gitignore, /\/native-compute\/\*/);
  assert.match(gitignore, /!\/native-compute\/\.gitkeep/);
  assert.ok(existsSync(join(root, 'src-tauri/native-compute/.gitkeep')));
});
