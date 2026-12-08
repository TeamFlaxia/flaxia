// Flaxia Computers: running a launcher app in the guest.
//
// A port of unkernel's launcher runtime (web/src/launcher.ts, MIT,
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>) to Flaxia's kernel handle:
// the app registry is the same one (../apps/), and this module owns the part
// that touches the machine:
// - availability: the app's `needs` against what this PC has;
// - packages: apt-get install (Debian, the image's lists refreshed once);
// - files: written into the guest as the user;
// - downloads/bundles: fetched by the page and pushed into the guest;
// - commands: run in a terminal with $SUDO = sudo -n, in the app's dir.
//
// A page app (kind "page") opens a Flaxia Computers window itself.

import type { KernelHandle } from 'unkernel/web';
import type { AppDef, AppDownload, AppFile, AppFiles, FileSpec, TerminalApp } from '../apps/types.ts';

/** What this PC can give an app, from the runtime's configuration. */
export interface LaunchCapabilities {
  display: boolean;
  net: boolean;
  sound: boolean;
  wayland: boolean;
  vk: boolean;
  serial: boolean;
  bluetooth: boolean;
  camera: boolean;
  cpus: number;
  /** The guest distro: Flaxia Computers runs Debian 13. */
  distro: 'debian';
}

export interface LaunchStatus {
  message: string;
  /** 0 to 1 where known (a download's bytes), else null. */
  progress?: number | null;
}

export interface LaunchContext {
  vm: KernelHandle;
  capabilities: LaunchCapabilities;
  /** Open (or reuse) a terminal running `command`. */
  openTerminal(command: string): Promise<void>;
  /** Run `command` in the background, without a terminal (a GUI app); its output goes to log. */
  runDetached?(command: string): Promise<void>;
  log(line: string): void;
  status(update: LaunchStatus): void;
  /** The app's run was cancelled (the page went, the PC stopped). */
  signal?: AbortSignal;
  /** The page's apt state (the package lists are refreshed once); a fresh one when omitted. */
  apt?: AptState;
}

/** Why `app` cannot run on this PC now, or null. */
export function unavailableReason(app: AppDef, caps: LaunchCapabilities): string | null {
  const needs = app.needs;
  if (needs) {
    if (needs.display && !caps.display) return 'needs the display';
    if (needs.net && !caps.net) return 'needs the network';
    if (needs.sound && !caps.sound) return 'needs sound';
    if (needs.wayland && !caps.wayland) return 'needs the Wayland desktop';
    if (needs.vk && !caps.vk) return 'needs guest Vulkan';
    if (needs.serial && !caps.serial) return 'needs a serial port';
    if (needs.bluetooth && !caps.bluetooth) return 'needs Bluetooth';
    if (needs.camera && !caps.camera) return 'needs the camera';
    if (needs.cpus && caps.cpus < needs.cpus) return `needs ${needs.cpus} CPUs`;
  }
  if (app.kind !== 'page' && app.packages && !app.packages[caps.distro]) return `is not packaged for ${caps.distro}`;
  return null;
}

/** A shell word, single-quoted. */
export function shQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** Bytes as base64 (chunked, so a large file does not blow the call stack). */
export function toBase64(data: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < data.length; i += step) binary += String.fromCharCode(...data.subarray(i, i + step));
  return btoa(binary);
}

/** Write a file in the guest as the user (dirs made, contents over stdin). */
export async function writeGuestFile(
  vm: KernelHandle,
  path: string,
  data: string | Uint8Array,
  log: (line: string) => void,
): Promise<void> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const dir = path.replace(/\/[^/]*$/, '');
  const command = `mkdir -p ${shQuote(dir)} && base64 -d > ${shQuote(path)}`;
  const result = await vm.exec('sh', ['-c', command], {
    user: 'user',
    input: toBase64(bytes),
    timeout: 120_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(`Could not write ${path}: ${(result.stderr || result.stdout).trim()}`);
  }
  log(`[host] wrote ${path} (${bytes.length} bytes)`);
}

/** What is known for one page's apt use: the lists are refreshed once. */
export interface AptState {
  listsRefreshed: boolean;
}

/** A fresh apt state (one per ComputersRuntime, or per test). */
export function aptState(): AptState {
  return { listsRefreshed: false };
}

/** Install Debian packages that are not there yet (apt). */
export async function installPackages(
  vm: KernelHandle,
  packages: readonly string[],
  ctx: Pick<LaunchContext, 'log' | 'status'>,
  state: AptState = aptState(),
): Promise<void> {
  if (!packages.length) return;
  const probe = await vm.exec('sh', ['-c', packages.map((p) => `dpkg -s ${shQuote(p)} >/dev/null 2>&1`).join(' && ')], {
    user: 'user',
    timeout: 20_000,
  });
  if (probe.exitCode === 0) return;
  if (!state.listsRefreshed) {
    ctx.status({ message: 'Refreshing Debian package lists…' });
    const update = await vm.exec('sudo', ['-n', 'apt-get', 'update'], { user: 'user', timeout: 240_000 });
    if (update.exitCode !== 0) {
      const detail = (update.stderr || update.stdout).trim().split('\n').slice(-3).join(' ');
      throw new Error(`Could not refresh Debian package lists${detail ? `: ${detail}` : ''}`);
    }
    state.listsRefreshed = true;
  }
  ctx.status({ message: `Installing ${packages.join(' ')}…` });
  ctx.log(`[host] apt-get install ${packages.join(' ')}`);
  const apt = (args: string[], timeout = 1_800_000) =>
    vm.exec('sudo', ['-n', 'apt-get', ...args], { user: 'user', timeout });
  const installArgs = ['install', '-y', '-q', '-o', 'DPkg::Lock::Timeout=600', '--no-install-recommends', ...packages];
  let install = await apt(installArgs);
  if (install.exitCode !== 0) {
    // unkernel's installer: finish an interrupted dpkg, refresh the lists,
    // then mend half-installed dependencies before the last try.
    ctx.log('[host] apt failed; finishing dpkg and retrying…');
    await vm.exec('sudo', ['-n', 'dpkg', '--configure', '-a'], { user: 'user', timeout: 600_000 }).catch(() => {});
    await apt(['update', '-q'], 240_000).catch(() => {});
    install = await apt(installArgs);
    if (install.exitCode !== 0) {
      await apt(['install', '-f', '-y', '-q', '-o', 'DPkg::Lock::Timeout=600'], 600_000).catch(() => {});
      install = await apt(installArgs);
    }
  }
  if (install.exitCode !== 0) {
    const detail = (install.stderr || install.stdout).trim().split('\n').slice(-3).join(' ');
    throw new Error(`Could not install ${packages.join(' ')}${detail ? `: ${detail}` : ''}`);
  }
}

/** Fetch a file the app needs and push it into the guest at `path`. */
async function pushDownload(
  vm: KernelHandle,
  file: AppDownload | FileSpec,
  path: string,
  ctx: LaunchContext,
): Promise<void> {
  ctx.status({ message: `Downloading ${path.split('/').pop() ?? path}…` });
  const response = await fetch(file.url, { signal: ctx.signal });
  if (!response.ok) throw new Error(`Download failed: ${file.url} (${response.status})`);
  const total = Number(response.headers.get('content-length') ?? file.size ?? 0) || 0;
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      loaded += value.byteLength;
      if (total)
        ctx.status({
          message: `Downloading ${path.split('/').pop() ?? path}… ${Math.round((loaded / total) * 100)}%`,
          progress: loaded / total,
        });
    }
  } else {
    const buffer = new Uint8Array(await response.arrayBuffer());
    chunks.push(buffer);
    loaded = buffer.byteLength;
  }
  const bytes = new Uint8Array(loaded);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  await writeGuestFile(vm, path, bytes, ctx.log);
}

/** The app's files as path → bytes (a function is loaded now). */
async function appFiles(
  files: AppFiles | (() => Promise<AppFiles>) | undefined,
): Promise<[string, string | AppFile][]> {
  const value = typeof files === 'function' ? await files() : files;
  return Object.entries(value ?? {});
}

/** Where a relative path goes: the app's dir, or the home directory. */
function inAppDir(dir: string, path: string): string {
  if (path.startsWith('/')) return path;
  if (path.startsWith('~/')) return `$HOME/${path.slice(2)}`;
  return `${dir}/${path}`;
}

/**
 * Run a terminal app: install what it needs, put its files in the guest,
 * then run its commands in a terminal. Resolves once the terminal is open
 * (the app itself keeps running there).
 */
export async function launchApp(app: AppDef, ctx: LaunchContext): Promise<'page' | 'terminal'> {
  if (app.kind === 'page') {
    app.open();
    ctx.log(`[host] opened ${app.title}`);
    return 'page';
  }
  return launchTerminalApp(app, ctx);
}

/** The guest user's home directory, absolute (the app paths use $HOME). */
async function guestHome(vm: KernelHandle): Promise<string> {
  const result = await vm.exec('sh', ['-c', 'printf %s "$HOME"'], { user: 'user', timeout: 15_000 });
  const home = result.stdout.trim();
  if (result.exitCode !== 0 || !home.startsWith('/')) throw new Error('Could not read the guest home directory');
  return home;
}

async function launchTerminalApp(app: TerminalApp, ctx: LaunchContext): Promise<'terminal'> {
  const why = unavailableReason(app, ctx.capabilities);
  if (why) throw new Error(`${app.title} ${why}`);
  const home = await guestHome(ctx.vm);
  const expand = (path: string): string => (path.startsWith('$HOME') ? `${home}${path.slice('$HOME'.length)}` : path);
  const dir = expand(app.dir ?? '$HOME/.apps/' + app.id);

  const packages = app.packages?.[ctx.capabilities.distro] ?? [];
  if (packages.length) await installPackages(ctx.vm, packages, ctx, ctx.apt ?? aptState());

  const mk = await ctx.vm.exec('sh', ['-c', `mkdir -p ${shQuote(dir)}`], { user: 'user', timeout: 30_000 });
  if (mk.exitCode !== 0) throw new Error(`Could not make ${dir}: ${(mk.stderr || mk.stdout).trim()}`);

  for (const [path, file] of await appFiles(app.files)) {
    const content = typeof file === 'string' ? file : file.content;
    const mode = typeof file === 'string' ? 0o644 : (file.mode ?? 0o644);
    const target = expand(inAppDir(dir, path));
    await writeGuestFile(ctx.vm, target, content, ctx.log);
    if (mode !== 0o644) {
      await ctx.vm.exec('sh', ['-c', `chmod ${mode.toString(8)} ${shQuote(target)}`], {
        user: 'user',
        timeout: 30_000,
      });
    }
  }

  for (const download of app.downloads ?? []) {
    await pushDownload(ctx.vm, download, expand(inAppDir(dir, download.path)), ctx);
  }

  if (app.bundle) {
    const bundleDir = expand(inAppDir(dir, app.bundle.path));
    const files = await app.bundle.files();
    for (const file of files) {
      const name = new URL(file.url).pathname.split('/').pop() ?? 'file';
      await pushDownload(ctx.vm, file, `${bundleDir}/${name}`, ctx);
    }
  }

  // The run script: the app's commands, $SUDO as Flaxia's passwordless sudo.
  const lines = ['#!/bin/sh', 'set -e', `cd ${shQuote(dir)}`, 'SUDO="sudo -n"', 'export SUDO', ...app.commands];
  const script = `${lines.join('\n')}\n`;
  const scriptPath = `${home}/.flaxia-computers/apps/${app.id}/run.sh`;
  await writeGuestFile(ctx.vm, scriptPath, script, ctx.log);
  await ctx.vm.exec('sh', ['-c', `chmod 755 ${shQuote(scriptPath)}`], { user: 'user', timeout: 30_000 });

  ctx.status({ message: `Starting ${app.title}…` });
  // Wayland apps run under the guest's `wland` wrapper, which starts the relay
  // and gives the whole script the Wayland session (as unkernel's launcher does).
  const command = app.needs?.wayland ? `wland sh ${shQuote(scriptPath)}` : `sh ${shQuote(scriptPath)}`;
  // A GUI app (terminal: none) shows its own window: no terminal, its output goes to the log.
  if (app.terminal === 'none' && ctx.runDetached) await ctx.runDetached(command);
  else await ctx.openTerminal(command);
  return 'terminal';
}
