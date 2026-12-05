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
          if (text) log(`[firefox] ${text}`);
        }
      }
    } catch {
      // The session ended; the window (if any) is gone with it.
    } finally {
      reader.releaseLock();
    }
  })();
  void session.ended.catch(() => {});
}
