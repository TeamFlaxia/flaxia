// Theia runtime config: constants, account disk keys, env overrides, devices.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  THEIA_CPUS,
  THEIA_DISK_BYTES,
  THEIA_DISK_PREFIX,
  THEIA_DISK_VERSION,
  THEIA_DISPLAY_HEIGHT,
  THEIA_DISPLAY_WIDTH,
  THEIA_FIREFOX_CPUS,
  THEIA_IMAGE_PATH,
  THEIA_MEMORY_MIB,
  THEIA_NET_ROUTES,
  THEIA_WISP_SERVERS,
  THEIA_WISP_TICKET_URL,
  theiaAccountKey,
  theiaCpus,
  theiaDeviceOverride,
  theiaDevices,
  theiaDiskName,
  theiaHostDevices,
  theiaImageUrl,
  theiaWispServers,
  theiaWispServerWithTicket,
  theiaWispTicketEndpoint,
} from '../src/lib/theia/config.ts';
import { isDataDiskResetError } from '../src/lib/theia/disk-errors.ts';
import { theiaDiskResetOptions } from '../src/lib/theia/os-settings.ts';

describe('Theia config constants', () => {
  it('pins the image route, disk format and runtime sizing', () => {
    assert.equal(THEIA_IMAGE_PATH, '/theia/alpine.erofs');
    assert.equal(THEIA_DISK_PREFIX, 'flaxia-theia');
    assert.equal(THEIA_DISK_VERSION, 'v1');
    assert.equal(THEIA_DISK_BYTES, 4 * 1024 ** 3);
    assert.equal(THEIA_DISPLAY_WIDTH, 1280);
    assert.equal(THEIA_DISPLAY_HEIGHT, 800);
    assert.equal(THEIA_MEMORY_MIB, 1024);
    assert.equal(THEIA_CPUS, 4);
    assert.equal(THEIA_FIREFOX_CPUS, 2);
    assert.deepEqual(THEIA_WISP_SERVERS, ['wss://wisp.flaxia.app/']);
  });

  it('keeps a chat-only workspace boot headless', () => {
    const runtime = readFileSync(new URL('../src/lib/theia/runtime.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(runtime, /theiaDevices\s*\(/, 'runtime must not probe/attach GL/Vulkan devices');
    assert.doesNotMatch(runtime, /\b(gl|gpu|vk|display):\s*(devices\.|display\b)/);
  });

  it('has no plain-HTTP route overrides (Alpine uses HTTPS through Wisp)', () => {
    assert.deepEqual({ ...THEIA_NET_ROUTES }, {});
    assert.ok(Object.isFrozen(THEIA_NET_ROUTES));
  });
});

describe('theiaCpus', () => {
  it('uses 2 CPUs for Firefox and 4 elsewhere, capped by host cores', () => {
    assert.equal(theiaCpus('Mozilla/5.0 Firefox/140.0', 8), 2);
    assert.equal(theiaCpus('Mozilla/5.0 Chrome/140.0', 8), 4);
    assert.equal(theiaCpus('Mozilla/5.0 Chrome/140.0', 2), 2);
    assert.equal(theiaCpus('Mozilla/5.0 Chrome/140.0', 1), 1);
    assert.equal(theiaCpus('Mozilla/5.0 Chrome/140.0', 0), 4);
    assert.equal(theiaCpus('Mozilla/5.0 Firefox/140.0', 0), 2);
  });
});

describe('theiaAccountKey and theiaDiskName', () => {
  it('sanitizes the account prefix and appends a 16-hex digest', () => {
    const key = theiaAccountKey('user/name with spaces');
    assert.match(key, /^user_name_with_spaces-[0-9a-f]{16}$/);
    assert.equal(theiaAccountKey('  acct  '), theiaAccountKey('acct'));
  });

  it('keeps distinct account ids on distinct disks', () => {
    assert.notEqual(theiaAccountKey('alice'), theiaAccountKey('bob'));
    assert.notEqual(theiaAccountKey('a_b'), theiaAccountKey('a-b'));
    assert.match(theiaDiskName('alice'), /^flaxia-theia-alice-[0-9a-f]{16}$/);
  });

  it('throws for an empty account id', () => {
    assert.throws(() => theiaAccountKey('   '), /Flaxia account id is required for Theia/);
  });
});

describe('image and Wisp overrides', () => {
  it('defaults to the same-origin image and accepts a trimmed override', () => {
    assert.equal(theiaImageUrl(), THEIA_IMAGE_PATH);
    assert.equal(theiaImageUrl('  '), THEIA_IMAGE_PATH);
    assert.equal(theiaImageUrl(' https://mirror.example/alpine.erofs '), 'https://mirror.example/alpine.erofs');
  });

  it('defaults to the Flaxia Wisp proxy and splits comma overrides', () => {
    assert.deepEqual(theiaWispServers(), ['wss://wisp.flaxia.app/']);
    assert.deepEqual(theiaWispServers(' wss://a.example/ , wss://b.example/ '), [
      'wss://a.example/',
      'wss://b.example/',
    ]);
    assert.deepEqual(theiaWispServers(','), ['wss://wisp.flaxia.app/']);
  });

  it('attaches the Wisp ticket as a query parameter', () => {
    assert.equal(
      theiaWispServerWithTicket('wss://wisp.flaxia.app/', 'v1.abc.sig'),
      'wss://wisp.flaxia.app/?ticket=v1.abc.sig',
    );
    assert.equal(theiaWispServerWithTicket('wss://wisp.example/ws?x=1', 'tkt'), 'wss://wisp.example/ws?x=1&ticket=tkt');
    assert.equal(theiaWispServerWithTicket('wss://wisp.example/', '  '), 'wss://wisp.example/');
  });

  it('pins the ticket endpoint on the Flaxia Wisp domain', () => {
    assert.equal(THEIA_WISP_TICKET_URL, 'https://wisp.flaxia.app/api/theia/wisp-ticket');
  });

  it('derives the HTTP ticket endpoint from a Wisp server URL', () => {
    assert.equal(theiaWispTicketEndpoint('wss://wisp.flaxia.app/'), 'https://wisp.flaxia.app/api/theia/wisp-ticket');
    assert.equal(theiaWispTicketEndpoint('wss://wisp.example/ws?x=1'), 'https://wisp.example/api/theia/wisp-ticket');
    assert.equal(theiaWispTicketEndpoint('ws://localhost:8791/'), 'http://localhost:8791/api/theia/wisp-ticket');
    assert.equal(theiaWispTicketEndpoint('https://wisp.example/'), 'https://wisp.example/api/theia/wisp-ticket');
    assert.equal(theiaWispTicketEndpoint(), 'https://wisp.flaxia.app/api/theia/wisp-ticket');
    assert.equal(theiaWispTicketEndpoint('   '), 'https://wisp.flaxia.app/api/theia/wisp-ticket');
    assert.equal(theiaWispTicketEndpoint('not a url'), 'https://wisp.flaxia.app/api/theia/wisp-ticket');
    assert.equal(theiaWispTicketEndpoint('ftp://wisp.example/'), 'https://wisp.flaxia.app/api/theia/wisp-ticket');
  });
});

describe('theiaDiskResetOptions', () => {
  it('targets the account data disk with the pinned version and idb backend', () => {
    assert.deepEqual(theiaDiskResetOptions('alice'), {
      name: theiaDiskName('alice'),
      version: THEIA_DISK_VERSION,
      backend: 'idb',
    });
  });
});

describe('isDataDiskResetError', () => {
  it('only classifies the explicit data-disk format error (also as a cause)', () => {
    const format = Object.assign(new Error('saved disk has another identity'), { name: 'DataDiskFormatError' });
    assert.equal(isDataDiskResetError(format), true);
    assert.equal(isDataDiskResetError(new Error('image missing')), false);
    assert.equal(isDataDiskResetError(Object.assign(new Error('boot'), { cause: format })), true);
    assert.equal(isDataDiskResetError({ name: 'BootError' }), false);
    assert.equal(isDataDiskResetError(null), false);
  });
});

describe('device probing and overrides', () => {
  it('enables gpu always and follows host GL/WebGPU capabilities', () => {
    assert.deepEqual(theiaDevices({ webgl2: false, webgpu: false }, ''), { gl: false, gpu: true, vk: false });
    assert.deepEqual(theiaDevices({ webgl2: true, webgpu: true }, ''), { gl: true, gpu: true, vk: true });
  });

  it('honours forced device lists and all', () => {
    assert.deepEqual(theiaDevices({ webgl2: false, webgpu: false }, 'gl,vk'), { gl: true, gpu: true, vk: true });
    assert.deepEqual(theiaDevices({ webgl2: false, webgpu: false }, 'all'), { gl: true, gpu: true, vk: true });
    assert.deepEqual(theiaDevices({ webgl2: true, webgpu: false }, 'VK'), { gl: true, gpu: true, vk: true });
  });

  it('reads ?devices= and returns empty when unset', () => {
    assert.equal(theiaDeviceOverride('?devices=gl,vk'), 'gl,vk');
    assert.equal(theiaDeviceOverride('?foo=1'), '');
    assert.equal(theiaDeviceOverride(''), '');
  });

  it('returns a stable probe object in Node', () => {
    const probed = theiaHostDevices();
    assert.equal(probed.webgl2, false);
    assert.equal(probed.webgpu, false);
    assert.equal(theiaHostDevices(), probed);
  });
});
