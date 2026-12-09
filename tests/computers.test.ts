// Flaxia Computers: account-scoped portable PC wiring.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { resolveAuthRedirect } from '../src/lib/auth-guard.ts';
import {
  COMPUTERS_CPUS,
  COMPUTERS_DISK_VERSION,
  COMPUTERS_IMAGE_PATH,
  COMPUTERS_MEMORY_MIB,
  COMPUTERS_NET_ROUTES,
  COMPUTERS_RETIRED_DISK_VERSIONS,
  COMPUTERS_WAYLAND_PORT,
  COMPUTERS_WISP_SERVERS,
  computersAccountKey,
  computersDiskName,
  computersImageUrl,
  computersWispServers,
} from '../src/lib/computers/config.ts';
import { snapshotWindows } from '../src/lib/computers/taskbar.ts';
import { navItemsFor, navToolItemsFor } from '../src/lib/nav-items.ts';
import { parseRoute } from '../src/lib/router.ts';
import { viewToBottomNavId } from '../src/lib/view-nav.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('Flaxia Computers config', () => {
  it('uses one stable account-scoped data disk', () => {
    assert.match(computersDiskName('user-123'), /^flaxia-computers-user-123-[0-9a-f]{16}$/);
    assert.equal(computersDiskName('user-123'), computersDiskName('user-123'));
    assert.notEqual(computersDiskName('user-123'), computersDiskName('user-456'));
    assert.equal(COMPUTERS_DISK_VERSION, 'v2');
    assert.ok(COMPUTERS_RETIRED_DISK_VERSIONS.includes('v1'));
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
    assert.equal(computersImageUrl('https://cdn.example/debian.erofs'), 'https://cdn.example/debian.erofs');
    assert.equal(computersImageUrl('  '), COMPUTERS_IMAGE_PATH);
  });

  it('defaults to the unkernel Wisp proxy and allows an override', () => {
    assert.deepEqual(computersWispServers(), [...COMPUTERS_WISP_SERVERS]);
    assert.deepEqual(computersWispServers('wss://a.example/, wss://b.example/'), [
      'wss://a.example/',
      'wss://b.example/',
    ]);
    assert.deepEqual(computersWispServers('   '), [...COMPUTERS_WISP_SERVERS]);
  });

  it('routes Debian apt traffic through fetch() like unkernel.dev', () => {
    // apt talks plain HTTP to deb.debian.org; answering it with fetch() from
    // the CORS mirror is what makes apt work where the Wisp path stalls.
    assert.equal(COMPUTERS_NET_ROUTES['deb.debian.org'], 'https://mirror.unkernel.dev/deb');
    assert.equal(COMPUTERS_NET_ROUTES['mirror.unkernel.dev'], 'https://mirror.unkernel.dev');
    assert.ok(Object.isFrozen(COMPUTERS_NET_ROUTES));
  });

  it('is sized like a small PC and talks to the guest relay on vsock 1023', () => {
    assert.equal(COMPUTERS_MEMORY_MIB, 2048);
    assert.equal(COMPUTERS_CPUS, 4);
    assert.equal(COMPUTERS_WAYLAND_PORT, 1023);
  });
});

describe('Flaxia Computers XP shell', () => {
  it('uses scoped XP.css and XP semantic window chrome', () => {
    const css = read('../src/lib/computers/xp.css');
    assert.match(css, /@scope \(\.computers-page\) \{/m);
    assert.match(css, /xp\.css\/dist\/XP\.css|Generated from xp\.css/);

    const page = read('../src/lib/svelte/ComputersPage.svelte');
    assert.match(page, /xp-desktop/);
    assert.match(page, /WindowFrame/);
    assert.match(page, /Taskbar/);
    assert.match(page, /Launcher/);
    assert.match(page, /SettingsApp/);

    // The window chrome and its controls live in the reusable frame.
    const frame = read('../src/lib/svelte/computers/WindowFrame.svelte');
    assert.match(frame, /class="title-bar xp-title"/);
    assert.match(frame, /class="title-bar-text"/);
    assert.match(frame, /class="title-bar-controls"/);
    assert.match(frame, /aria-label="Close"/);
    assert.match(frame, /class="window-body xp-body"/);
    assert.match(frame, /class="status-bar xp-status-bar"/);

    // The taskbar keeps the XP start button.
    const taskbar = read('../src/lib/svelte/computers/Taskbar.svelte');
    assert.match(taskbar, /class="taskbar-start/);
  });

  it('hides Flaxia rails inside the XP desktop but keeps it full width', () => {
    const css = read('../src/styles/redesign/pages.css');
    assert.match(css, /\.main-container:has\(\.computers-page\) \{\s*max-width: 100% !important;/);
    assert.match(
      css,
      /\.main-container:has\(\.computers-page\) > \.left-nav,[\s\S]{0,120}\.right-panel \{\s*display: none;/,
    );
    // The mobile bottom nav goes too, and takes its reserved height with it.
    assert.match(css, /body:has\(\.computers-page\) \.bottom-nav \{\s*display: none;/);
    assert.match(css, /body:has\(\.computers-page\) \{\s*--bottom-nav-h: 0px;/);
  });

  it('ships xp.css as a pinned dependency', () => {
    const pkg = JSON.parse(read('../package.json')) as { dependencies?: Record<string, string> };
    assert.ok(pkg.dependencies?.['xp.css'], 'xp.css dependency');
  });
});

describe('Flaxia Computers taskbar', () => {
  it('renders nothing before the desktop attaches', () => {
    assert.deepEqual(snapshotWindows(null), []);
    assert.deepEqual(snapshotWindows(undefined), []);
  });

  it('mirrors wland.windows() on onWindowsChange', () => {
    const win = { key: 'c1s1', title: 'Welcome to Firefox', appId: 'firefox-esr', focused: true, minimized: false };
    const calls = { n: 0 };
    const wland = {
      windows: () => {
        calls.n += 1;
        return [win];
      },
    };
    assert.deepEqual(snapshotWindows(wland), [win]);
    assert.equal(calls.n, 1);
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

  it('returns to /home when the PC is powered off', () => {
    const page = read('../src/lib/svelte/ComputersPage.svelte');
    assert.match(page, /await runtime\?\.shutdown\(\)[\s\S]{0,240}navigate\('\/home'\)/);
  });

  it('lives in the toolbox, not the primary rail, behind experimental features', () => {
    assert.ok(navToolItemsFor(true, { experimentalFeatures: true }).some((item) => item.id === 'computers'));
    assert.ok(!navToolItemsFor(true).some((item) => item.id === 'computers'));
    assert.ok(!navToolItemsFor(false, { experimentalFeatures: true }).some((item) => item.id === 'computers'));
    assert.ok(!navItemsFor(true).some((item) => item.id === 'computers'));
    assert.equal(viewToBottomNavId('computers'), 'computers');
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

  it('builds unkernel stock Debian: no Xfce, no X server, no React', () => {
    const script = read('../packages/flaxia-computers/image/build.sh');
    assert.match(script, /UNKERNEL_REF=/);
    assert.match(script, /guest\/build\.sh distro "\$distro"/);
    assert.match(script, /distro="debian"/);
    assert.doesNotMatch(script, /xserver-xorg|xfce4|nextra/i);

    const runtime = read('../src/lib/computers/runtime.ts');
    assert.doesNotMatch(runtime, /Xorg|xfce4|xserver/i);
    assert.match(runtime, /shm: true/);
    assert.match(runtime, /kind: 'wisp', servers: this\.#wispServers, routes:/);
    // apt's plain-HTTP hosts are answered by fetch() from unkernel's mirror.
    assert.match(runtime, /COMPUTERS_NET_ROUTES/);
  });

  it('mounts wland over the guest relay and wterm on the guest pty', () => {
    const runtime = read('../src/lib/computers/runtime.ts');
    assert.match(runtime, /vm\.vsock\.listen\(COMPUTERS_WAYLAND_PORT\)/);
    assert.match(runtime, /createWland\(\{/);
    assert.match(runtime, /createStreamLink\(listener\)/);
    assert.match(runtime, /handleSource\(vm\)/);
    assert.match(runtime, /wland\/wland\.wasm\?url/);

    const terminal = read('../src/lib/computers/terminal.ts');
    assert.match(terminal, /from '@wterm\/dom'/);
    assert.match(terminal, /vm\.spawn\(/);
  });

  it('installs and starts Firefox as a Wayland window', () => {
    const apps = read('../src/lib/computers/apps.ts');
    assert.match(apps, /'firefox-esr'/);
    assert.match(apps, /MOZ_ENABLE_WAYLAND|wland firefox-esr/);
    assert.match(apps, /libegl1/);
  });

  it('exposes the image build as an npm script', () => {
    const pkg = JSON.parse(read('../package.json')) as { scripts?: Record<string, string> };
    assert.equal(pkg.scripts?.['build:computers-image'], 'bash packages/flaxia-computers/image/build.sh');
  });

  it('holds a per-account cross-tab disk lock', () => {
    const runtime = read('../src/lib/computers/runtime.ts');
    const lock = read('../src/lib/computers/shell/disk-lock.ts');
    assert.match(lock, /navigator\.locks\.request/);
    assert.match(runtime, /kwdisk:\$\{computersDiskName/);
    assert.doesNotMatch(runtime, /allow-same-origin/);
    // The lock only goes back after the kernel worker stopped: a second tab
    // must never be able to write while this one still is.
    assert.match(runtime, /await this\.stopKernel\(vm\);\s*\n\s*this\.releaseDiskLock\(\)/);
  });

  it('keeps the desktop page free of React and of an iframe', () => {
    const files = [
      '../src/lib/svelte/ComputersPage.svelte',
      '../src/routes/computers/+page.svelte',
      '../src/lib/computers/runtime.ts',
    ].map(read);
    for (const source of files) {
      assert.doesNotMatch(source, /from ['"]react['"]|react-dom/);
      assert.doesNotMatch(source, /<iframe/);
    }
  });
});

describe('Flaxia Computers apps and display', () => {
  it('sizes the disk and pins the Minecraft version in config', () => {
    const config = read('../src/lib/computers/config.ts');
    assert.match(config, /COMPUTERS_DISK_BYTES/);
    assert.match(config, /COMPUTERS_MINECRAFT_VERSION = '1\.16\.5'/);
  });

  it('installs portablemc and runs Minecraft on Xorg', () => {
    const apps = read('../src/lib/computers/apps.ts');
    assert.match(apps, /portablemc/);
    assert.match(apps, /--lwjgl 3\.3\.1/);
    assert.match(apps, /Xorg :0/);
    assert.match(apps, /installMinecraft/);
    assert.match(apps, /launchMinecraft/);
  });

  it('wires the display, audio, and app controls through the runtime', () => {
    const runtime = read('../src/lib/computers/runtime.ts');
    assert.match(runtime, /display:/);
    assert.match(runtime, /onDisplay/);
    assert.match(runtime, /sound:/);
    assert.match(read('../src/lib/computers/desktop-disk.ts'), /size: COMPUTERS_DISK_BYTES/);

    const page = read('../src/lib/svelte/ComputersPage.svelte');
    assert.match(page, /computers-display-canvas/);
    assert.match(page, /startDisplaySurface/);
    // Apps come from the ported unkernel registry and run through the shared runtime.
    assert.match(page, /launchApp/);
    assert.match(page, /appById/);
    assert.match(page, /SettingsApp/);
    assert.match(page, /Taskbar/);
  });

  it('adds Minecraft and OpenCode strings to both locales', () => {
    for (const locale of ['../public/locales/en.json', '../public/locales/ja.json']) {
      const messages = JSON.parse(read(locale)) as Record<string, string>;
      assert.equal(messages['computers.minecraft'], 'Minecraft');
      assert.equal(messages['computers.opencode'], 'OpenCode');
    }
  });
});
