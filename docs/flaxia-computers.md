# Flaxia Computers

- Status: v2 (portable mode; Flaxia-owned Wisp proxy and snapshots later)
- Updated: 2026-12-06
- Related: `packages/flaxia-computers/`, `src/routes/computers/`,
  `src/lib/computers/`, `packages/flaxia-computers/image/build.sh`

Flaxia Computers gives every Flaxia account one portable Debian 13 PC. It is
a normal Flaxia page (`/computers`, SvelteKit + ShellLayout), not an iframe:
the desktop is unkernel's own Wayland compositor (`wland`) with apps as
windows inside the page. There is no Xfce and no X11 desktop: the window
manager, titlebars and app windows are wland's, and the UI is **Svelte 5 +
scoped XP.css (Windows XP-style, no React)**. The one X11 path is Minecraft:
LWJGL's GLFW is X11-only, so the game runs on a guest Xorg (modesetting +
glamor) and paints into the page's Display window.

## Contract

| Item | v1 |
|---|---|
| Access | Flaxia account required |
| PCs per account | exactly one |
| Mode | portable (local browser execution) |
| Image | `debian.erofs` (unkernel's stock Debian distro) |
| Architecture | aarch64 |
| OS | Debian 13 (trixie) |
| Desktop | wland (Wayland compositor in WebAssembly), apps as windows |
| X11 / Xfce | X11 only for Minecraft's Display window (guest Xorg modesetting/glamor); no Xfce |
| UI | Svelte 5 + scoped XP.css (no React) |
| Terminal | wterm (`@wterm/dom`) on the guest's pty (kwtty) |
| Apps | Firefox (Wayland), OpenCode (terminal), Minecraft Java 1.16.5 (X11 Display) |
| Sound | guest ALSA through `createAudioOut` (user-gesture enable) |
| Data disk | 4 GiB per account, IndexedDB (`kwdata`) |
| Network | guest TCP through a Wisp proxy (v1: `wss://wisp.unkernel.dev:6680/`) |
| Persistence | account-scoped `kwdata` disk |
| Cross-device sync | no (later) |
| Shared running VM | no |

`portable` means the canonical image is identical for everyone, while changes
stay on the account's own data disk.

## v2 acceptance

Inside the page's desktop, the terminal runs `uname -a` and
`cat /etc/os-release` (Debian 13), Firefox opens a Google search, OpenCode
opens in a terminal, and Minecraft Java Edition 1.16.5 reaches its title
screen in the Display window. Minecraft is the newest release that runs on
the guest's OpenGL 2.1 (1.17+ need a 3.2 core profile); guest GL is
accelerated through virgl on the page's WebGL2.

## Runtime

`src/lib/computers/runtime.ts` boots unkernel in a Web Worker
(`createKernel({ worker: true, shm: true, gl, gpu, vk, net, disks, display, sound })`),
listens on vsock port 1023 for the guest's wland relay, and hands the
connection to `wland/client` with the kwshm buffer source. wland owns the
desktop element's children and its window manager (titlebars, drag, resize,
Alt+F9/F10/F11). The terminal mounts `@wterm/dom` and a guest login shell;
Firefox installs then starts `wland firefox-esr`.

The page also owns a framebuffer canvas: `src/lib/computers/display.ts`
paints `vm.frame()` (the guest's Xorg scanout) and forwards keyboard,
pointer, wheel and pointer-lock through `vm.evdev`. Sound goes through one
`createAudioOut` sink, resumed by the tray's "enable sound" button because
browsers require a gesture. The account disk is 4 GiB (`size` on the data
disk spec; an existing disk grows, never shrinks).

## Apps

- **Firefox** — Debian's `firefox-esr` on wland, installed on first use.
- **OpenCode** — the image's `/usr/lib/kw/bin/opencode`, opened in a wterm
  terminal; the same shell has Node, npm and Python for writing programs.
- **Minecraft Java 1.16.5** — `portablemc` (pipx) with aarch64 LWJGL 3.3.1
  and OpenJDK 21, on the guest Xorg. The first launch installs X/Java/pipx
  and downloads a few hundred MB from Mojang into `~/.minecraft`.

## Image

`packages/flaxia-computers/image/build.sh` builds unkernel's stock `debian`
distro (pinned `v0.3.0-flaxia.1`) into `public/computers/debian.erofs`.

The image is ~74 MiB, over Pages' 25 MiB per-file limit, so production serves
it from the `flaxia-content` R2 bucket through
`src/routes/computers/debian.erofs/+server.ts` (same origin, Range requests
forwarded to R2). After a build, upload it once:

```sh
npx wrangler r2 object put flaxia-content/computers/debian.erofs \
  --file public/computers/debian.erofs \
  --content-type application/octet-stream
```

It
needs Node.js >= 24 and Zig 0.16 (unkernel's prerequisites) plus network on
the first run. That
image already carries the kw layer (kwtty, the wlandr relay, the kwvk ICD)
and a pinned wlandr release. Firefox is not baked in: the app installs it
in-guest on first use. Minecraft, Xorg and OpenJDK are installed on the
first launch too.

## Network

v1 uses unkernel.dev's public Wisp proxy (`wss://wisp.unkernel.dev:6680/`,
overridable with `VITE_COMPUTERS_WISP_SERVERS`). Wisp gives the guest TCP
(and DNS names resolved by the proxy at connect time); plain-HTTP content is
visible to the proxy, guest TLS is end to end. A Flaxia-owned Wisp proxy
(Cloudflare Worker + `cloudflare:sockets`, authenticated, rate-limited) is a
separate later deploy unit.

## Headers

`/computers` and its image need cross-origin isolation (JSPI +
SharedArrayBuffer):

```txt
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

These are scoped to Computers in `_headers`, the Vite dev server, and
`src/hooks.server.ts`. They are not site-wide because COEP would break
third-party images and frames elsewhere in Flaxia.


## Screenshots (v1)

![Windows XP-style desktop: full width, Flaxia rails hidden, taskbar](screenshots/computers-xp-desktop.png)

![Windows XP-style Start menu](screenshots/computers-xp-start.png)

![XP command prompt: uname -a and /etc/os-release](screenshots/computers-xp-terminal.png)

![Firefox as a wland window in the XP taskbar](screenshots/computers-xp-firefox.png)
