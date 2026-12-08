// Flaxia Computers: running launcher apps in the guest.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { KernelHandle } from 'unkernel/web';
import type { App, AppDef } from '../src/lib/computers/apps/types.ts';
import {
  aptState,
  installPackages,
  type LaunchCapabilities,
  type LaunchContext,
  launchApp,
  shQuote,
  toBase64,
  unavailableReason,
  writeGuestFile,
} from '../src/lib/computers/shell/app-runtime.ts';

const CAPS: LaunchCapabilities = {
  display: true,
  net: true,
  sound: true,
  wayland: true,
  vk: true,
  serial: false,
  bluetooth: false,
  camera: false,
  cpus: 4,
  distro: 'debian',
};

interface ExecCall {
  file: string;
  args: string[];
  opts: Record<string, unknown>;
}

function fakeVm(answer?: (call: ExecCall) => { stdout?: string; stderr?: string; exitCode?: number } | undefined) {
  const calls: ExecCall[] = [];
  const vm = {
    exec: async (file: string, args: string[] = [], opts: Record<string, unknown> = {}) => {
      const call = { file, args, opts };
      calls.push(call);
      const custom = answer?.(call);
      if (custom)
        return {
          stdout: custom.stdout ?? '',
          stderr: custom.stderr ?? '',
          exitCode: custom.exitCode ?? 0,
          signal: null,
        };
      if (file === 'sh' && args[0] === '-c' && args[1]?.includes('printf %s "$HOME"')) {
        return { stdout: '/home/user', stderr: '', exitCode: 0, signal: null };
      }
      if (args.includes('dpkg -s') || args[1]?.startsWith('dpkg -s'))
        return { stdout: '', stderr: '', exitCode: 1, signal: null };
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    },
  } as unknown as KernelHandle;
  return { vm, calls };
}

function context(vm: KernelHandle, opened: string[] = []): LaunchContext {
  return {
    vm,
    capabilities: CAPS,
    openTerminal: async (command) => {
      opened.push(command);
    },
    log: () => {},
    status: () => {},
  };
}

const terminalApp = (over: Partial<Record<string, unknown>> = {}): AppDef =>
  ({
    id: 'demo',
    title: 'Demo',
    desc: 'A demo',
    kind: 'terminal',
    packages: { debian: ['demo-pkg'] },
    files: { 'note.txt': 'hello', 'tool.sh': { content: '#!/bin/sh\necho hi\n', mode: 0o755 } },
    commands: ['echo hi'],
    ...over,
  }) as unknown as AppDef;

describe('Flaxia Computers app runtime', () => {
  it('explains why an app cannot run', () => {
    assert.equal(unavailableReason(terminalApp(), CAPS), null);
    assert.match(unavailableReason(terminalApp({ needs: { serial: true } }), CAPS) ?? '', /serial/);
    assert.match(unavailableReason(terminalApp({ needs: { cpus: 8 } }), CAPS) ?? '', /8 CPUs/);
    assert.match(
      unavailableReason(terminalApp({ packages: { alpine: ['x'] } }), CAPS) ?? '',
      /not packaged for debian/,
    );
  });

  it('quotes shell words and encodes files', () => {
    assert.equal(shQuote('a b'), `'a b'`);
    assert.equal(shQuote("it's"), `'it'\\''s'`);
    assert.equal(toBase64(new TextEncoder().encode('hello')), 'aGVsbG8=');
  });

  it('writes a guest file over stdin', async () => {
    const { vm, calls } = fakeVm();
    await writeGuestFile(vm, '/home/user/dir/a.txt', 'hello', () => {});
    const call = calls.at(-1);
    assert.equal(call?.file, 'sh');
    assert.equal(call?.args[1], `mkdir -p '/home/user/dir' && base64 -d > '/home/user/dir/a.txt'`);
    assert.equal(call?.opts.input, 'aGVsbG8=');
  });

  it('refreshes apt lists once, then installs only', async () => {
    const { vm, calls } = fakeVm();
    const state = aptState();
    const ctx = { log: () => {}, status: () => {} };
    await installPackages(vm, ['demo-pkg'], ctx, state);
    assert.ok(calls.some((c) => c.file === 'sudo' && c.args.includes('update')));
    assert.ok(calls.some((c) => c.file === 'sudo' && c.args.includes('install')));
    assert.equal(state.listsRefreshed, true);

    const before = calls.length;
    await installPackages(vm, ['demo-pkg'], ctx, state);
    const after = calls.slice(before);
    assert.ok(!after.some((c) => c.args.includes('update')));
    assert.ok(after.some((c) => c.args.includes('install')));
  });

  it('skips apt when every package is installed', async () => {
    const { vm, calls } = fakeVm((call) => (call.args[1]?.startsWith('dpkg -s') ? { exitCode: 0 } : undefined));
    await installPackages(vm, ['demo-pkg'], { log: () => {}, status: () => {} });
    assert.equal(calls.length, 1);
  });

  it('runs a terminal app: packages, files, run.sh, then the terminal', async () => {
    const { vm, calls } = fakeVm();
    const opened: string[] = [];
    await launchApp(terminalApp({ needs: { wayland: true } }), context(vm, opened));

    assert.ok(calls.some((c) => c.file === 'sudo' && c.args.includes('install')));
    const writeNote = calls.find((c) => c.args[1]?.includes(`> '/home/user/.apps/demo/note.txt'`));
    assert.ok(writeNote, 'note.txt written into the app dir');
    const chmod = calls.find((c) => c.args[1]?.includes(`chmod 755 '/home/user/.apps/demo/tool.sh'`));
    assert.ok(chmod, 'the executable file gets its mode');
    const script = calls.find((c) => c.args[1]?.includes(`> '/home/user/.flaxia-computers/apps/demo/run.sh'`));
    assert.ok(script, 'run.sh written');
    assert.match(
      String(script?.opts.input ? Buffer.from(String(script.opts.input), 'base64').toString() : ''),
      /SUDO="sudo -n"/,
    );
    assert.deepEqual(opened, [`wland sh '/home/user/.flaxia-computers/apps/demo/run.sh'`]);
  });

  it('runs a GUI app detached, without a terminal', async () => {
    const { vm } = fakeVm();
    const opened: string[] = [],
      detached: string[] = [];
    const ctx: LaunchContext = {
      ...context(vm, opened),
      runDetached: async (command) => {
        detached.push(command);
      },
    };
    await launchApp(terminalApp({ packages: { debian: [] }, terminal: 'none' }), ctx);
    assert.deepEqual(opened, []);
    assert.deepEqual(detached, [`sh '/home/user/.flaxia-computers/apps/demo/run.sh'`]);
  });

  it('opens a page app through its own open()', async () => {
    let opened = 0;
    const app = { id: 'settings', title: 'Settings', desc: 'x', kind: 'page', open: () => opened++ } as unknown as App;
    assert.equal(await launchApp(app, context(fakeVm().vm)), 'page');
    assert.equal(opened, 1);
  });

  it('rejects an unavailable app before touching the guest', async () => {
    const { vm, calls } = fakeVm();
    await assert.rejects(launchApp(terminalApp({ needs: { camera: true } }), context(vm)), /camera/);
    assert.equal(calls.length, 0);
  });

  it('rejects when apt fails', async () => {
    const { vm } = fakeVm((call) =>
      call.file === 'sudo' && call.args.includes('install') ? { stderr: 'E: broken', exitCode: 100 } : undefined,
    );
    await assert.rejects(launchApp(terminalApp(), context(vm)), /Could not install demo-pkg: E: broken/);
  });
});
