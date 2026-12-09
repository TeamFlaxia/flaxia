# Flaxia Computers

- Status: v3 (unkernel's PC UI ported to the XP shell; portable mode,
  Flaxia-owned Wisp proxy and snapshots later)
- Updated: 2026-12-07
- Related: `packages/flaxia-computers/`, `src/routes/computers/`,
  `src/lib/computers/`, `src/lib/svelte/computers/`,
  `packages/flaxia-computers/image/build.sh`

Flaxia Computers gives every Flaxia account one portable Debian 13 PC. It is
a normal Flaxia page (`/computers`, SvelteKit + ShellLayout), not an iframe:
the desktop is unkernel's own Wayland compositor (`wland`) with apps as
windows inside the page. There is no Xfce and no X11 desktop: the window
manager, titlebars and app windows are wland's, and the UI is **Svelte 5 +
scoped XP.css (classic desktop skin, no React)**. The one X11 path is Minecraft:
LWJGL's GLFW is X11-only, so the game runs on a guest Xorg (modesetting +
glamor) and paints into the page's Display window.

## Shell (ported from unkernel's PC UI)

The page's own desktop shell is a port of unkernel.dev's PC interface into
Svelte, keeping the classic desktop skin:

- **Taskbar / dock** (`src/lib/svelte/computers/Taskbar.svelte`): the XP start
  button (the one menu entry) and tray, with unkernel's Dock behaviour: a
  magnifying strip of pinned and open-window tiles with running dots, one
  hover label, a tile menu, and auto-hide with the same reveal delays (120 ms
  mouse reveal, 350 ms hide, 2500 ms after touch). Apps open from the Start
  menu (All Programs lists every app), or Ctrl-A o.
- **Boot screen** (`BootScreen.svelte`): the power-on show, a BIOS text screen
  then the XP splash with the kernel's progress; Esc skips it.
- **Task Manager** (`TaskManager.svelte`, Ctrl+Shift+Esc or the Start menu):
  XP's Applications / Processes / Performance tabs, listing the page's
  windows, the guest's Wayland windows, and the guest's `ps` processes (End
  Process sends them a signal).
- **All Programs** (`StartMenu.svelte`): the whole app catalog from the Start
  menu, grouped in unkernel's folders, with a search field and a Back button.
- **App catalog** (`src/lib/computers/apps/`): unkernel's 81 apps in
  their 11 groups, ported as data (MIT). Terminal apps run in the guest
  through `src/lib/computers/shell/app-runtime.ts` (apt packages, guest files,
  downloads and the app's commands in a terminal); page apps open the shell's
  windows.
- **Settings** (`SettingsApp.svelte`): unkernel's sections (Machine, Storage,
  Network, Display and sound, Desktop, Keyboard, Session, About) in an XP
  two-pane window, wired to Flaxia's runtime, disk, prefs and shortcut table.
- **Desktop windows** (`WindowFrame.svelte`, `src/lib/computers/shell/page-windows.svelte.ts`,
  `effects.ts`, `snap.ts`): XP frames for the page's windows with unkernel's
  open/close/minimize/restore effects (genie into the taskbar tile), FLIP for
  maximize/restore, edge snapping, dragging and resizing.
- **Guest windows** (`guest-wm.ts`): the taskbar can tile the guest's Wayland
  windows into halves and quarters through wland's `setTiled`, and restore
  their own size.
- **Keyboard** (`src/lib/computers/shell/keys.ts`): unkernel's Ctrl-A prefix
  table (Ctrl-Shift chords, Apple Cmd variants) bound to the shell's actions.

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
| UI | Svelte 5 + scoped XP.css (no React); the desktop shell is unkernel's PC UI ported |
| Terminal | wterm (`@wterm/dom`) on the guest's pty (kwtty) |
| Apps | unkernel's app catalog (81 apps, 11 groups) running in the guest; Firefox, Minecraft Java 1.16.5 (X11 Display) and the terminal among them |
| Sound | guest ALSA through `createAudioOut` (user-gesture enable) |
| Data disk | 4 GiB per account, IndexedDB (`kwdata`) |
| Network | guest TCP through a Wisp proxy (v1: `wss://wisp.unkernel.dev:6680/`), with Debian's apt hosts answered by `fetch()` from unkernel's CORS mirror |
| Persistence | account-scoped `kwdata` disk |
| Cross-device sync | no (later) |
| Shared running VM | no |

`portable` means the canonical image is identical for everyone, while changes
stay on the account's own data disk.

## v2 acceptance

Inside the page's desktop, the terminal runs `uname -a` and
`cat /etc/os-release` (Debian 13), Firefox opens a Google search, and
Minecraft Java Edition 1.16.5 reaches its title screen in the Display window.
Minecraft is the newest release that runs on the guest's OpenGL 2.1 (1.17+
need a 3.2 core profile); guest GL is accelerated through virgl on the page's
WebGL2. All Programs lists the same apps as unkernel.dev, and a terminal app
installs what it names with apt on first launch.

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

The app catalog is unkernel's (ported, MIT): 81 apps in 11 groups
(system, agents, tools, runtimes, servers, linux, browsers, desktop, games,
media, gl). Each app's metadata, icon, package list, files and commands are
the same as on unkernel.dev; `app-runtime.ts` runs them in this guest:

- **Firefox** / **Chromium** / **Ladybird** — Wayland windows on wland,
  installed on first use.
- **Minecraft Java 1.16.5** — `portablemc` (pipx) with aarch64 LWJGL 3.3.1
  and OpenJDK 21, on the guest Xorg. The first launch installs X/Java/pipx
  and downloads a few hundred MB from Mojang into `~/.minecraft`.
- **Terminal apps** (htop, tmux, nvim, Doom, the games, the agents, the
  runtimes, …) open in a wterm terminal after their apt packages are in.
- **Display** (X11) and the **System** window (status, environment, kernel
  log, errors) are the page's own.
- **Settings** is the page's own, on unkernel's sections.

An app that needs a device this page does not offer (serial, Bluetooth, the
camera) shows why in All Programs instead of starting.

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
and a pinned wlandr release. Firefox is not baked into the image: it is on
the desktop data disk below (and the app installs it in-guest if it is
missing). Minecraft, Xorg and OpenJDK are installed on the first launch
too.

### The desktop data disk

An account's data disk starts from the desktop disk: a prebuilt kwdata image
with Firefox, its GL stack and OpenCode installed (unkernel's
`guest/distro/debian/desktop-disk.sh`, built against the same Debian image).
The runtime downloads it on the first boot of a new disk, and the v1 disks
before it are cleared (nobody keeps them). It is 334 MiB as a gzipped
kwsparse image, over wrangler's 300 MiB upload limit, so it lives in R2 as
two parts (`computers/debian-desktop.kwsparse.gz.part0/.part1`) and
`src/routes/computers/debian-desktop.kwsparse.gz/+server.ts` streams them in
order. Rebuild it when `debian.erofs` changes: the overlay upper is tied to
the image id.

## Network

v1 uses unkernel.dev's public Wisp proxy (`wss://wisp.unkernel.dev:6680/`,
overridable with `VITE_COMPUTERS_WISP_SERVERS`). Wisp gives the guest TCP
(and DNS names resolved by the proxy at connect time); plain-HTTP content is
visible to the proxy, guest TLS is end to end. A Flaxia-owned Wisp proxy
(Cloudflare Worker + `cloudflare:sockets`, authenticated, rate-limited) is a
separate later deploy unit.

`COMPUTERS_NET_ROUTES` (`src/lib/computers/config.ts`) is the same fetch-route
set unkernel.dev uses: plain HTTP to `deb.debian.org` is answered by the
page's `fetch()` from `https://mirror.unkernel.dev/deb`, and the mirror's own
name maps to itself. This is what makes `apt-get` work: without it apt's HTTP
goes through Wisp and stalls. The rest of the guest's TCP still goes through
Wisp.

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

The page CSP comes from SvelteKit (`csp` in `vite.config.ts`, hash mode); no
static CSP is set for `/computers` in `_headers`, because a second policy can
only narrow the first. The sources Computers relies on are:

- `worker-src 'self' blob:` and `script-src ... blob:`: unkernel inlines its
  kernel, CPU and WASI workers as `blob:` URLs, and those workers inherit this
  policy.
- `script-src 'wasm-unsafe-eval'`: the SDK, wland, the GL/Vulkan renderers and
  Ruffle compile wasm. `'unsafe-eval'` is not needed (nothing calls JS
  `eval`/`new Function`), so it must stay out.
- `connect-src 'self' https: wss: blob: data:`: the guest image and desktop
  disk are same-origin `/computers/*` routes; the guest's network is the Wisp
  proxy (`wss:`), unkernel's apt mirror (`https:`) and the Crowd node's
  orchestrator (`https://crowd.flaxia.app` / `wss://crowd.flaxia.app`).

WebGL context loss and a missing `navigator.gpu` are environment limits, not
CSP: no CSP directive governs WebGL or WebGPU. A lost WebGL2 context is
recreated by the SDK on the next GL use, and Guest Vulkan stays off when the
browser has no WebGPU (Firefox on Linux, Chrome on unsupported GPUs).


## Screenshots

The v3 shell (unkernel's PC UI ported into the XP look; made by
`tests/computers-shell.browser.mjs`):

![Classic-style desktop with the dock-like taskbar and a terminal window](screenshots/computers-shell-desktop.png)

![All Programs: unkernel's app catalog in folders, with search](screenshots/computers-shell-programs.png)

![Settings: unkernel's sections in an XP two-pane window](screenshots/computers-shell-settings.png)

The v1 shell, for comparison:

![Classic-style desktop: full width, Flaxia rails hidden, taskbar](screenshots/computers-xp-desktop.png)

![Classic Start menu](screenshots/computers-xp-start.png)

![XP command prompt: uname -a and /etc/os-release](screenshots/computers-xp-terminal.png)

![Firefox as a wland window in the XP taskbar](screenshots/computers-xp-firefox.png)
