// Flaxia Computers: the GUI apps.
//
// The guest's wland relay (wlandr) is started by `wland CMD` when needed and
// links to the page over vsock; any Wayland app started in the guest then
// shows as a window in the page. Firefox is Debian's firefox-esr, installed
// on first use (the guest has network through the Wisp proxy) and started
// with MOZ_ENABLE_WAYLAND from the kw layer's profile script.
import type { KernelHandle } from 'unkernel/web';

/** Debian packages Firefox needs (its EGL/GLES, which the package does not pull). */
export const FIREFOX_PACKAGES = ['firefox-esr', 'libegl1', 'libegl-mesa0', 'libgles2'] as const;

export interface InstallResult {
  ok: boolean;
  message: string;
}

/** Install Firefox in the guest. Long: Debian's package plus its dependencies. */
export async function installFirefox(vm: KernelHandle, log: (line: string) => void): Promise<InstallResult> {
  // Already there (the desktop data disk carries it): no apt run at all.
  const have = await vm.exec('sh', ['-lc', 'command -v firefox-esr'], { user: 'user', timeout: 10_000 });
  if (have.exitCode === 0 && have.stdout.trim()) return { ok: true, message: 'Firefox is already installed.' };
  // The image is pinned, so its package lists age: refresh them first (the
  // guest's network goes through the Wisp proxy) or Debian's pool answers
  // 404 for a version that has since moved.
  log('[host] refreshing Debian package lists…');
  const update = await vm.exec('sudo', ['-n', 'apt-get', 'update'], { user: 'user', timeout: 240_000 });
  if (update.exitCode !== 0) {
    const detail = (update.stderr || update.stdout || '').trim().split('\n').slice(-3).join(' ');
    return { ok: false, message: `Could not refresh Debian package lists${detail ? `: ${detail}` : ''}` };
  }
  const args = ['-n', 'apt-get', 'install', '-y', '--no-install-recommends', ...FIREFOX_PACKAGES];
  log(`[host] installing ${FIREFOX_PACKAGES.join(' ')}…`);
  const result = await vm.exec('sudo', args, { user: 'user', timeout: 240_000 });
  if (result.exitCode !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-3).join(' ');
    return { ok: false, message: `Firefox could not be installed${detail ? `: ${detail}` : ''}` };
  }
  return { ok: true, message: 'Firefox installed.' };
}

/**
 * Start Firefox as a Wayland window. `wland CMD` starts the guest's relay
 * when it is not running and gives the command the Wayland session; the
 * window appears in the page through the page's wland listener.
 */
export async function launchFirefox(vm: KernelHandle, log: (line: string) => void): Promise<void> {
  const session = await vm.spawn('sh', ['-lc', 'exec /usr/lib/kw/bin/wland firefox-esr'], {
    user: 'user',
    pty: true,
  });
  log('[host] Firefox started.');
  streamSession(session, log, '[firefox]');
}

// Ported from unkernel (TeamFlaxia/unkernel v0.3.0-flaxia.1, MIT): X.Org on
// the guest DRM device, and Minecraft 1.16.5 through portablemc.
export const X_KMS_PACKAGES = [
  'xserver-xorg-core',
  'xserver-xorg-input-evdev',
  'x11-xserver-utils',
  'libgl1-mesa-dri',
  'libglx-mesa0',
] as const;

export const X_KMS_SH = `#!/bin/sh
# Start X on /dev/dri/card0 (modesetting + glamor), run CLIENT on it
# (glxgears by default), and stop X when the client ends.
set -e
stop() { [ -z "$follow" ] || kill "$follow" 2>/dev/null || true; sudo pkill -x Xorg 2>/dev/null || true; }
trap stop EXIT
trap 'exit 130' INT TERM
if [ ! -S /tmp/.X11-unix/X0 ]; then
	sudo sh -c 'Xorg :0 -config kw-kms.conf -nolisten tcp >/tmp/Xorg.kms.out 2>&1 &'
	i=0
	while [ ! -S /tmp/.X11-unix/X0 ]; do
		i=$((i + 1))
		[ $i -gt 120 ] && { echo "X did not start: /var/log/Xorg.0.log, /tmp/Xorg.kms.out"; exit 1; }
		sleep 0.5
	done
	sleep 1
fi
export DISPLAY=:0 SDL_VIDEODRIVER=x11 GDK_BACKEND=x11 QT_QPA_PLATFORM=xcb XDG_SESSION_TYPE=x11
unset WAYLAND_DISPLAY
perl -MSocket -e '
socket(my $s, 16, SOCK_DGRAM, 15) or die "uevent socket: $!\\n";
bind($s, pack("S S L L", 16, 0, 0, 1)) or die "uevent bind: $!\\n";
while (defined recv($s, my $m, 8192, 0)) {
	my %e = map { split /=/, $_, 2 } grep { /=/ } split /\\0/, $m;
	next unless ($e{SUBSYSTEM} // "") eq "drm" && ($e{HOTPLUG} // "") eq "1";
	for my $o (map { /^(\\S+) connected/ ? $1 : () } \`xrandr\`) { system("xrandr", "--output", $o, "--auto") }
}' &
follow=$!
KW_X_SIZE=$(xrandr 2>/dev/null | sed -n 's/.* current \\([0-9]*\\) x \\([0-9]*\\),.*/\\1x\\2/p')
export KW_X_SIZE
! command -v glxinfo >/dev/null || glxinfo -B | grep -E 'OpenGL renderer|OpenGL version|direct rendering' || true
echo "\${1:-glxgears} on X (\${KW_X_SIZE:-?}) in the Display window: Ctrl-C here stops it and X"
"\${@:-glxgears}"
`;

export const MINECRAFT_PACKAGES = ['openjdk-21-jre', 'pipx', ...X_KMS_PACKAGES] as const;

export const MC_SH = `#!/bin/sh
# Minecraft 1.16.5 through portablemc: aarch64 LWJGL natives, the system Java,
# X's screen size (KW_X_SIZE, from x.sh).
set -e
PMC="\${PIPX_HOME:-$HOME/.local/share/pipx}/venvs/portablemc/bin/portablemc"
[ -x "$PMC" ] || pipx install --force "portablemc<5"
JAVA=$(readlink -f "$(command -v java)")
set -- --jvm "$JAVA" --jvm-args="-Xmx\${MC_MEM:-1G} -Xms512M" --lwjgl 3.3.1 \\
	\${KW_X_SIZE:+--resolution "$KW_X_SIZE"} "$@"
case " $* " in *" -l "*|*" --login "*) ;; *) set -- "$@" -u "\${MC_USER:-Player}" ;; esac
exec "$PMC" start "$@" "\${MC_VERSION:-1.16.5}"
`;

function base64(text: string): string {
  // Scripts are ASCII; btoa is available in the page and in Node 16+.
  return typeof btoa === 'function' ? btoa(text) : '';
}

export async function writeGuestScript(
  vm: KernelHandle,
  name: string,
  content: string,
  log: (line: string) => void,
): Promise<void> {
  const dir = '$HOME/.flaxia-computers';
  const encoded = base64(content);
  const command = `mkdir -p "${dir}" && printf '%s' '${encoded}' | base64 -d > "${dir}/${name}" && chmod 755 "${dir}/${name}"`;
  const result = await vm.exec('sh', ['-c', command], { user: 'user', timeout: 30_000 });
  if (result.exitCode !== 0) {
    throw new Error(`Could not write ${name}: ${(result.stderr || result.stdout).trim()}`);
  }
  log(`[host] wrote ${dir}/${name}`);
}

export async function installMinecraft(vm: KernelHandle, log: (line: string) => void): Promise<InstallResult> {
  // The image can carry these already; skip a slow package-list refresh then.
  const present = await vm.exec('sh', ['-c', 'command -v Xorg && command -v java && command -v pipx'], {
    user: 'user',
    timeout: 10_000,
  });
  if (present.exitCode !== 0) {
    log('[host] refreshing Debian package lists…');
    const update = await vm.exec('sudo', ['-n', 'apt-get', 'update'], { user: 'user', timeout: 240_000 });
    if (update.exitCode !== 0) {
      const detail = (update.stderr || update.stdout || '').trim().split('\n').slice(-3).join(' ');
      return { ok: false, message: `Could not refresh Debian package lists${detail ? `: ${detail}` : ''}` };
    }
    log(`[host] installing ${MINECRAFT_PACKAGES.join(' ')}…`);
    const result = await vm.exec(
      'sudo',
      ['-n', 'apt-get', 'install', '-y', '--no-install-recommends', ...MINECRAFT_PACKAGES],
      { user: 'user', timeout: 600_000 },
    );
    if (result.exitCode !== 0) {
      const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-3).join(' ');
      return { ok: false, message: `Minecraft dependencies could not be installed${detail ? `: ${detail}` : ''}` };
    }
  } else {
    log('[host] Minecraft dependencies are already in the image.');
  }
  await writeGuestScript(vm, 'x.sh', X_KMS_SH, log);
  await writeGuestScript(vm, 'mc.sh', MC_SH, log);
  return { ok: true, message: 'Minecraft 1.16.5 is ready.' };
}

export async function launchMinecraft(vm: KernelHandle, log: (line: string) => void): Promise<void> {
  const session = await vm.spawn('sh', ['-lc', 'exec "$HOME/.flaxia-computers/x.sh" "$HOME/.flaxia-computers/mc.sh"'], {
    user: 'user',
    pty: true,
  });
  log('[host] Minecraft 1.16.5 started (X11 in the Display window).');
  streamSession(session, log, '[minecraft]');
}

export function streamSession(
  session: { output: ReadableStream<Uint8Array>; ended?: Promise<unknown> },
  log: (line: string) => void,
  prefix: string,
): void {
  void (async () => {
    const reader = session.output.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.byteLength) continue;
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) {
          const text = line.trim();
          if (text) log(`${prefix} ${text}`);
        }
      }
    } catch {
      // The session ended.
    } finally {
      reader.releaseLock();
    }
  })();
  void session.ended?.catch(() => {});
}
