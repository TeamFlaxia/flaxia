#!/usr/bin/env node
// Runs the native (static SPA) Vite build with BUILD_TARGET=native.
// A Node wrapper keeps this working on Windows, where the inline
// `BUILD_TARGET=native vite build` form is not valid cmd.exe syntax.
import { spawnSync } from 'node:child_process';

const result = spawnSync('vite', ['build'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, BUILD_TARGET: 'native' },
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
