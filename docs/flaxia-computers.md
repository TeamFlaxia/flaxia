# Flaxia Computers

- Status: v1 (portable mode; Flaxia-owned Wisp proxy and snapshots later)
- Updated: 2026-12-04
- Related: `packages/flaxia-computers/`, `src/routes/computers/`,
  `src/lib/computers/`, `packages/flaxia-computers/image/build.sh`

Flaxia Computers gives every Flaxia account one portable Debian 13 PC. It is
a normal Flaxia page (`/computers`, SvelteKit + ShellLayout), not an iframe:
the desktop is unkernel's own Wayland compositor (`wland`) with apps as
windows inside the page. **No Xfce, no X11**: the window manager, titlebars
and app windows are wland's, and the UI is **Svelte 5 + scoped XP.css (Windows XP-style, no React)**.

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
| X11 / Xfce | none (no Xorg, no Xwayland apps, no Xfce) |
| UI | Svelte 5 + scoped Tailwind v4 (no React) |
| Terminal | wterm (`@wterm/dom`) on the guest's pty (kwtty) |
| Network | guest TCP through a Wisp proxy (v1: `wss://wisp.unkernel.dev:6680/`) |
| Persistence | account-scoped `kwdata` disk |
| Cross-device sync | no (later) |
| Shared running VM | no |

`portable` means the canonical image is identical for everyone, while changes
stay on the account's own data disk.

## v1 acceptance

Inside the page's desktop, the terminal runs `uname -a` and
`cat /etc/os-release` (Debian 13), and Firefox opens a Google search. Firefox
is Debian's `firefox-esr`, installed on first use (the guest has network) and
started as a Wayland window (`wland firefox-esr`).

## Runtime

`src/lib/computers/runtime.ts` boots unkernel in a Web Worker
(`createKernel({ worker: true, shm: true, gl, gpu, vk, net, disks })`),
listens on vsock port 1023 for the guest's wland relay, and hands the
connection to `wland/client` with the kwshm buffer source. wland owns the
desktop element's children and its window manager (titlebars, drag, resize,
Alt+F9/F10/F11). The terminal mounts `@wterm/dom` and a guest login shell;
Firefox installs then starts `wland firefox-esr`.

Input, clipboard and drag-and-drop are wland's and wterm's; the page draws
no framebuffer canvas.

## Image

`packages/flaxia-computers/image/build.sh` builds unkernel's stock `debian`
distro (pinned `v0.3.0-flaxia.1`) into `public/computers/debian.erofs`. It
needs Node.js >= 24 and Zig 0.16 (unkernel's prerequisites) plus network on
the first run. That
image already carries the kw layer (kwtty, the wlandr relay, the kwvk ICD)
and a pinned wlandr release. Firefox is not baked in: the app installs it
in-guest on first use.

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
