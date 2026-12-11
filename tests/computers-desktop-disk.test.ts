// Flaxia Computers: the desktop data disk's decision logic (no browser).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COMPUTERS_DESKTOP_DISK_ADOPT_BLOCKS,
  COMPUTERS_DESKTOP_DISK_TEMPLATE,
  COMPUTERS_DISK_VERSION,
  computersDiskName,
} from '../src/lib/computers/config.ts';
import { bootDisk, confirmDesktopDisk, createKernelWithDisk } from '../src/lib/computers/desktop-disk.ts';
import {
  type DesktopDiskMarker,
  type DesktopDiskState,
  desktopDiskMarkerKey,
  parseDesktopDiskMarker,
  planDesktopDisk,
  serializeDesktopDiskMarker,
} from '../src/lib/computers/desktop-disk-plan.ts';

const TEMPLATE = 'desktop-test';
const ADOPT = 1000;
const marker: DesktopDiskMarker = { uid: 'uid-1', template: TEMPLATE };
const state = (over: Partial<DesktopDiskState> = {}): DesktopDiskState => ({
  exists: true,
  complete: true,
  uid: 'uid-1',
  blocks: 500,
  ...over,
});

describe('Flaxia Computers desktop disk plan', () => {
  it('downloads the desktop template when there is no disk', () => {
    assert.equal(planDesktopDisk({ exists: false, complete: false }, null, TEMPLATE, ADOPT).action, 'replace');
  });

  it('replaces a disk that was never fully seeded, however large the identity', () => {
    // A cut-off seed writes the identity (exists) but not "initialized".
    const plan = planDesktopDisk(state({ complete: false, blocks: 0 }), null, TEMPLATE, ADOPT);
    assert.equal(plan.action, 'replace');
    assert.match(plan.reason, /never fully seeded/);
  });

  it('replaces an initialized but empty disk (the bug: it stayed empty forever)', () => {
    const plan = planDesktopDisk(state({ blocks: 554 }), null, TEMPLATE, ADOPT);
    assert.equal(plan.action, 'replace');
    assert.match(plan.reason, /no desktop apps/);
  });

  it('keeps a disk seeded from this template', () => {
    assert.equal(planDesktopDisk(state(), marker, TEMPLATE, ADOPT).action, 'keep');
  });

  it('replaces a disk recreated since it was marked (a fallback seed)', () => {
    const plan = planDesktopDisk(state({ uid: 'uid-2', blocks: 554 }), marker, TEMPLATE, ADOPT);
    assert.equal(plan.action, 'replace');
    assert.match(plan.reason, /recreated/);
  });

  it('replaces a disk seeded from an older template', () => {
    const plan = planDesktopDisk(state(), { uid: 'uid-1', template: 'desktop-old' }, TEMPLATE, ADOPT);
    assert.equal(plan.action, 'replace');
    assert.match(plan.reason, /newer desktop disk/);
  });

  it('adopts an existing desktop-sized disk without a marker instead of destroying it', () => {
    const plan = planDesktopDisk(state({ blocks: ADOPT }), null, TEMPLATE, ADOPT);
    assert.equal(plan.action, 'adopt');
    assert.match(plan.reason, /already holds/);
  });

  it('does not adopt a small disk just because it is initialized', () => {
    assert.equal(planDesktopDisk(state({ blocks: ADOPT - 1 }), null, TEMPLATE, ADOPT).action, 'replace');
  });

  it('treats a complete disk without a uid as unmarked', () => {
    assert.equal(planDesktopDisk(state({ uid: undefined, blocks: ADOPT }), marker, TEMPLATE, ADOPT).action, 'adopt');
  });

  it('keeps the adopt threshold between the empty and the desktop template', () => {
    // The bundled empty disk has ~554 blocks; the desktop template has 228,735.
    assert.ok(COMPUTERS_DESKTOP_DISK_ADOPT_BLOCKS > 554);
    assert.ok(COMPUTERS_DESKTOP_DISK_ADOPT_BLOCKS < 228_735);
    assert.match(COMPUTERS_DESKTOP_DISK_TEMPLATE, /^debian-desktop-/);
  });
});

describe('Flaxia Computers desktop disk marker', () => {
  it('round-trips a marker', () => {
    assert.deepEqual(parseDesktopDiskMarker(serializeDesktopDiskMarker(marker)), marker);
  });

  it('ignores malformed, truncated or foreign values', () => {
    for (const value of [
      null,
      undefined,
      '',
      '{',
      '[]',
      '{"uid":"x"}',
      '{"uid":"","template":"t"}',
      '{"uid":"x","template":1}',
      '"x"',
    ]) {
      assert.equal(parseDesktopDiskMarker(value), null, String(value));
    }
  });

  it('scopes the key to the account disk name', () => {
    assert.equal(desktopDiskMarkerKey('flaxia-computers-a-1'), 'flaxia-computers:desktop-disk:flaxia-computers-a-1');
    assert.notEqual(desktopDiskMarkerKey('flaxia-computers-a-1'), desktopDiskMarkerKey('flaxia-computers-b-2'));
  });
});

// ---- bootDisk / confirmDesktopDisk against a fake SDK module ----

interface FakeDisk extends DesktopDiskState {}

interface FakeMod {
  dataDiskInfo(options: { version?: string }): Promise<Record<string, unknown>>;
  resetDataDisk(): Promise<void>;
  createKernel(options: unknown): Promise<unknown>;
}

function fakeMod(disk: FakeDisk, options: { failCreates?: number } = {}) {
  const calls = { resets: 0, creates: 0 };
  const mod: FakeMod = {
    async dataDiskInfo({ version }) {
      if (version !== COMPUTERS_DISK_VERSION) return { backend: 'idb', exists: false, complete: false };
      return { backend: 'idb', ...disk };
    },
    async resetDataDisk() {
      calls.resets += 1;
      disk.exists = false;
      disk.complete = false;
      disk.uid = undefined;
      disk.blocks = 0;
    },
    async createKernel() {
      calls.creates += 1;
      if (calls.creates <= (options.failCreates ?? 0)) throw new Error('disk 0 (data): The I/O read operation failed.');
      return { kernel: true };
    },
  };
  return { mod: mod as unknown as Parameters<typeof bootDisk>[0], calls, disk };
}

async function withGlobals<T>(values: { localStorage?: unknown; fetch?: unknown }, run: () => Promise<T>): Promise<T> {
  const saved = Object.entries(values).map(([key]) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { value, configurable: true });
  try {
    return await run();
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe('Flaxia Computers desktop disk boot', () => {
  const account = 'account-1';
  const name = computersDiskName(account);
  const key = desktopDiskMarkerKey(name);
  const template = new Uint8Array([1, 2, 3]);

  it('replaces an initialized empty disk after the template downloaded', async () => {
    const storage = memoryStorage();
    const { mod, calls } = fakeMod({ exists: true, complete: true, uid: 'uid-empty', blocks: 554 });
    const boot = await withGlobals({ localStorage: storage, fetch: async () => new Response(template) }, () =>
      bootDisk(
        mod,
        account,
        () => {},
        () => {},
      ),
    );
    assert.deepEqual([...(boot.template as Uint8Array)], [...template]);
    assert.equal(boot.expectsDesktop, true);
    assert.equal(calls.resets, 1);
  });

  it('keeps a disk marked with this template without downloading', async () => {
    const storage = memoryStorage();
    storage.setItem(key, serializeDesktopDiskMarker({ uid: 'uid-1', template: COMPUTERS_DESKTOP_DISK_TEMPLATE }));
    const { mod, calls } = fakeMod({ exists: true, complete: true, uid: 'uid-1', blocks: 228_735 });
    let fetched = 0;
    const boot = await withGlobals(
      {
        localStorage: storage,
        fetch: async () => {
          fetched += 1;
          return new Response(template);
        },
      },
      () =>
        bootDisk(
          mod,
          account,
          () => {},
          () => {},
        ),
    );
    assert.equal(boot.template, 'bundled');
    assert.equal(boot.expectsDesktop, true);
    assert.equal(fetched, 0);
    assert.equal(calls.resets, 0);
  });

  it('keeps the old disk when the download fails', async () => {
    const storage = memoryStorage();
    storage.setItem(key, serializeDesktopDiskMarker({ uid: 'uid-1', template: 'desktop-old' }));
    const { mod, calls } = fakeMod({ exists: true, complete: true, uid: 'uid-1', blocks: 228_735 });
    const boot = await withGlobals(
      { localStorage: storage, fetch: async () => new Response('down', { status: 500 }) },
      () =>
        bootDisk(
          mod,
          account,
          () => {},
          () => {},
        ),
    );
    assert.equal(boot.template, 'bundled');
    assert.equal(boot.expectsDesktop, false);
    assert.match(boot.notice ?? '', /HTTP 500/);
    assert.equal(calls.resets, 0);
  });

  it('records the marker only for a complete disk', async () => {
    const storage = memoryStorage();
    const { mod } = fakeMod({ exists: true, complete: true, uid: 'uid-2', blocks: 228_735 });
    const boot = {
      name,
      template: 'bundled' as const,
      desktopTemplate: COMPUTERS_DESKTOP_DISK_TEMPLATE,
      expectsDesktop: true,
    };
    await withGlobals({ localStorage: storage }, () => confirmDesktopDisk(mod, boot, undefined, () => {}));
    assert.deepEqual(parseDesktopDiskMarker(storage.getItem(key)), {
      uid: 'uid-2',
      template: COMPUTERS_DESKTOP_DISK_TEMPLATE,
    });

    const incomplete = fakeMod({ exists: true, complete: false, uid: 'uid-3', blocks: 10 });
    await withGlobals({ localStorage: storage }, () => confirmDesktopDisk(incomplete.mod, boot, undefined, () => {}));
    assert.equal(storage.getItem(key), null);
  });

  it('clears the marker after a fallback so the next boot replaces the bundled disk', async () => {
    const storage = memoryStorage();
    storage.setItem(key, serializeDesktopDiskMarker({ uid: 'uid-1', template: COMPUTERS_DESKTOP_DISK_TEMPLATE }));
    const { mod } = fakeMod({ exists: true, complete: true, uid: 'uid-1', blocks: 228_735 });
    const boot = {
      name,
      template: 'bundled' as const,
      desktopTemplate: COMPUTERS_DESKTOP_DISK_TEMPLATE,
      expectsDesktop: true,
    };
    await withGlobals({ localStorage: storage }, () =>
      confirmDesktopDisk(mod, boot, 'the desktop disk failed', () => {}),
    );
    assert.equal(storage.getItem(key), null);
  });

  it('reports the fallback and clears the disk when the kernel rejects the desktop template', async () => {
    const { mod, calls } = fakeMod({ exists: false, complete: false }, { failCreates: 1 });
    const result = await createKernelWithDisk(mod, {}, name, template, () => {});
    assert.ok(result.vm);
    assert.match(result.fallback ?? '', /I\/O read operation failed/);
    assert.equal(calls.resets, 1);
    assert.equal(calls.creates, 2);
  });
});
