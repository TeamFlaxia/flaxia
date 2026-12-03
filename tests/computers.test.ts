// Flaxia Computers: account-scoped portable PC wiring.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { resolveAuthRedirect } from '../src/lib/auth-guard.ts';
import {
  COMPUTERS_DISK_VERSION,
  COMPUTERS_IMAGE_PATH,
  computersAccountKey,
  computersDiskName,
  computersImageUrl,
} from '../src/lib/computers/config.ts';
import { navItemsFor } from '../src/lib/nav-items.ts';
import { parseRoute } from '../src/lib/router.ts';
import { viewToBottomNavId } from '../src/lib/view-nav.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('Flaxia Computers config', () => {
  it('uses one stable account-scoped data disk', () => {
    assert.match(computersDiskName('user-123'), /^flaxia-computers-user-123-[0-9a-f]{16}$/);
    assert.equal(computersDiskName('user-123'), computersDiskName('user-123'));
    assert.notEqual(computersDiskName('user-123'), computersDiskName('user-456'));
    assert.equal(COMPUTERS_DISK_VERSION, 'v1');
  });

  it('makes safe, collision-free IndexedDB/OPFS names', () => {
    assert.match(computersAccountKey(' user@example.com '), /^user_example_com-[0-9a-f]{16}$/);
    // Distinct ids that sanitize to the same prefix still get distinct disks.
    assert.notEqual(computersAccountKey('a.b'), computersAccountKey('a_b'));
    assert.notEqual(computersAccountKey('user@example.com'), computersAccountKey('user@example.co'));
    assert.match(computersAccountKey('../../etc/passwd'), /^etc_passwd-[0-9a-f]{16}$/);
    assert.match(computersAccountKey('a'.repeat(80)), /^a{32}-[0-9a-f]{16}$/);
    assert.throws(() => computersAccountKey('   '), /account id is required/);
  });

  it('uses the canonical same-origin image unless overridden', () => {
    assert.equal(computersImageUrl(), COMPUTERS_IMAGE_PATH);
    assert.equal(
      computersImageUrl('https://cdn.example/flaxia-computers.erofs'),
      'https://cdn.example/flaxia-computers.erofs',
    );
    assert.equal(computersImageUrl('  '), COMPUTERS_IMAGE_PATH);
  });
});

describe('Flaxia Computers route', () => {
  it('parses /computers as a protected view', () => {
    assert.deepEqual(parseRoute('/computers', ''), {
      view: 'computers',
      postId: null,
      username: null,
      tag: null,
    });
    assert.equal(parseRoute('/computers/', '')?.view, 'computers');
  });

  it('requires a Flaxia account', () => {
    assert.deepEqual(resolveAuthRedirect('/computers', false), { path: '/login', view: 'login' });
    assert.equal(resolveAuthRedirect('/computers', true), null);
  });

  it('appears only for signed-in users and clears the bottom bar', () => {
    assert.ok(navItemsFor(true).some((item) => item.id === 'computers'));
    assert.ok(!navItemsFor(false).some((item) => item.id === 'computers'));
    assert.equal(viewToBottomNavId('computers'), '');
  });
});

describe('Flaxia Computers packaging', () => {
  it('scopes cross-origin isolation to /computers', () => {
    const headers = read('../_headers');
    assert.match(headers, /^\/computers\n(?:\s+.*\n)+/m);
    assert.match(headers, /Cross-Origin-Opener-Policy: same-origin/);
    assert.match(headers, /Cross-Origin-Embedder-Policy: require-corp/);
    assert.match(headers, /Cross-Origin-Resource-Policy: same-origin/);
  });

  it('builds a Debian 13 aarch64 Xfce image from NextraOS', () => {
    const script = read('../packages/flaxia-computers/image/build.sh');
    assert.match(script, /NEXTRAOS_REF=/);
    assert.match(script, /flaxia-computers/);
    assert.match(script, /xfce4-session/);
    assert.match(script, /xserver-xorg-video-fbdev/);
    assert.match(script, /guest\/build\.sh distro/);
  });

  it('exposes the image build as an npm script', () => {
    const pkg = JSON.parse(read('../package.json')) as { scripts?: Record<string, string> };
    assert.equal(pkg.scripts?.['build:computers-image'], 'bash packages/flaxia-computers/image/build.sh');
  });

  it('holds a per-account cross-tab disk lock', () => {
    const runtime = read('../src/lib/computers/runtime.ts');
    assert.match(runtime, /navigator\.locks\.request/);
    assert.match(runtime, /kwdisk:\$\{computersDiskName/);
    assert.doesNotMatch(runtime, /allow-same-origin/);
    // The lock only goes back after the kernel worker stopped: a second tab
    // must never be able to write while this one still is.
    assert.match(runtime, /await this\.stopKernel\(vm\);\s*\n\s*this\.releaseDiskLock\(\)/);
  });
});
